// Server only. Referral milestones, paid automatically in G$.
//
// Every MILESTONE_FRIENDS counted friends (10: at 10, 20, 30…) earns the
// referrer G$ worth MILESTONE_NGN naira (₦5,000, i.e. ₦500 a friend) at the G$
// price of the moment it is paid. The treasury sends it straight to the
// referrer's wallet; they can keep playing with it or cash it out to a bank
// with GoodCash. Nobody does anything by hand. Same model as Jara's.
//
// Why batches of 10: GoodCash's smallest cash-out is about 5,060 G$ (~₦800),
// so ₦500 alone could never be cashed out. ₦5,000 always can.
//
// "Counted" is lib/referralLedger's rule: a verified, new player who finished a
// match, counted once per GoodDollar identity. Referrals from before the ledger
// don't count here; they were paid in points (and some in naira) already.
//
// Safety:
//   • Off unless REFERRAL_G_PAYOUTS=on.
//   • The referrer must be GoodDollar-verified to be paid; otherwise the
//     milestone waits until they are.
//   • Never twice: one record per (referrer, milestone), claimed with SET NX,
//     marked "sending" BEFORE the transfer and put back only if nothing was
//     broadcast. A crash mid-send leaves "sending": an under-pay to settle by
//     hand, never a double-pay.
//   • A monthly naira budget (REFERRAL_PAYOUT_MONTHLY_CAP_NGN). Over it,
//     milestones wait for next month instead of draining the treasury.

import { createPublicClient, createWalletClient, http, parseEther, type PublicClient } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { celo } from "viem/chains";
import { redis } from "./redis";
import { GDOLLAR_ABI, GDOLLAR_CONTRACT, resolveGoodDollarIdentity } from "./gooddollar";
import { creditedSetKey } from "./referralLedger";

export const MILESTONE_FRIENDS = 10;
export const MILESTONE_NGN = 5_000;
const DEFAULT_MONTHLY_CAP_NGN = 50_000;

const YEAR_S = 365 * 24 * 60 * 60;
const milestoneKey = (referrer: string, n: number) => `referral-milestone:${referrer}:${n}`;
const milestoneSetKey = (referrer: string) => `referral-milestone:list:${referrer}`;
const monthKey = (month: string) => `referral-milestone:spent-ngn:${month}`;
/** Referrers with a milestone earned but not yet sent (cap, unverified, error). */
export const OWED_SET = "referral-milestone:owed";

export type MilestoneRecord = {
  referrer: string;
  milestone: number;
  friends: number;
  amountNgn: number;
  /** Fixed when sending starts, so a retry can't pay a different amount. */
  amountG: number | null;
  ngnPerG: number | null;
  status: "sending" | "paid";
  txHash: string | null;
  at: number;
  paidAt: number | null;
};

export function payoutsEnabled(): boolean {
  return process.env.REFERRAL_G_PAYOUTS === "on";
}

function monthlyCapNgn(): number {
  const n = Number(process.env.REFERRAL_PAYOUT_MONTHLY_CAP_NGN);
  return Number.isFinite(n) && n >= 0 ? n : DEFAULT_MONTHLY_CAP_NGN;
}

/** Milestones earned by `counted` friends that aren't in `done` yet, lowest first. */
export function milestonesDue(counted: number, done: number[]): number[] {
  const earned = Math.floor(Math.max(0, counted) / MILESTONE_FRIENDS);
  const have = new Set(done);
  const due: number[] = [];
  for (let n = 1; n <= earned; n++) if (!have.has(n)) due.push(n);
  return due;
}

/** G$ for a naira amount at `ngnPerG`, rounded up to the nearest 100 G$. */
export function gForNgn(ngn: number, ngnPerG: number): number {
  if (!(ngnPerG > 0)) throw new Error("no G$ price");
  return Math.ceil(ngn / ngnPerG / 100) * 100;
}

let priceCache: { rate: number; at: number } | null = null;

/** Naira per G$, from CoinGecko (cached 5 minutes). Throws rather than guess. */
export async function ngnPerG(): Promise<number> {
  if (priceCache && Date.now() - priceCache.at < 5 * 60_000) return priceCache.rate;
  const res = await fetch("https://api.coingecko.com/api/v3/simple/price?ids=gooddollar&vs_currencies=ngn", {
    cache: "no-store",
    signal: AbortSignal.timeout(8000),
  });
  const rate = ((await res.json()) as { gooddollar?: { ngn?: number } }).gooddollar?.ngn;
  if (!rate || !Number.isFinite(rate) || rate <= 0) throw new Error("no G$ price");
  priceCache = { rate, at: Date.now() };
  return rate;
}

function month(at = Date.now()): string {
  return new Date(at).toISOString().slice(0, 7);
}

export type PayoutOutcome =
  | { status: "off" }
  | { status: "nothing-due" }
  | { status: "waiting"; reason: "referrer-not-verified" | "monthly-cap" | "no-price" | "treasury-low" | "read-failed" }
  | { status: "paid"; milestones: number[]; txHashes: string[] }
  | { status: "failed"; error: string };

/**
 * Pay every milestone this referrer has earned and not been paid. Idempotent:
 * safe from the ledger, the cron sweep, anywhere, as often as you like.
 */
export async function payReferralMilestones(referrerAddress: string): Promise<PayoutOutcome> {
  if (!payoutsEnabled()) return { status: "off" };
  const referrer = referrerAddress.toLowerCase();

  const [counted, done] = await Promise.all([
    redis.smembers(creditedSetKey(referrer)).then((s) => s.length),
    redis.smembers(milestoneSetKey(referrer)).then((s) => s.map(Number)),
  ]);
  const due = milestonesDue(counted, done);
  if (!due.length) {
    await redis.srem(OWED_SET, referrer).catch(() => {});
    return { status: "nothing-due" };
  }
  // From here on, if anything stops us, the sweep comes back for it.
  await redis.sadd(OWED_SET, referrer).catch(() => {});

  const pc = createPublicClient({ chain: celo, transport: http(process.env.CELO_RPC_URL ?? "https://forno.celo.org") }) as PublicClient;
  try {
    const id = await resolveGoodDollarIdentity(pc, referrer);
    if (!id.isVerified) return { status: "waiting", reason: "referrer-not-verified" };
  } catch {
    return { status: "waiting", reason: "read-failed" };
  }

  let rate: number;
  try { rate = await ngnPerG(); } catch { return { status: "waiting", reason: "no-price" }; }

  const key = process.env.TREASURY_PRIVATE_KEY;
  if (!key) return { status: "failed", error: "Treasury not configured" };
  const account = privateKeyToAccount((key.startsWith("0x") ? key : `0x${key}`) as `0x${string}`);
  const wallet = createWalletClient({ account, chain: celo, transport: http(process.env.CELO_RPC_URL ?? "https://forno.celo.org") });

  const paid: number[] = [];
  const txHashes: string[] = [];
  for (const n of due) {
    // Budget first: reserve this milestone's naira, give it back if over.
    const m = month();
    const spent = await redis.incrby(monthKey(m), MILESTONE_NGN);
    if (spent === MILESTONE_NGN) await redis.expire(monthKey(m), 40 * 24 * 60 * 60);
    if (spent > monthlyCapNgn()) {
      await redis.incrby(monthKey(m), -MILESTONE_NGN).catch(() => {});
      return paid.length ? { status: "paid", milestones: paid, txHashes } : { status: "waiting", reason: "monthly-cap" };
    }

    const amountG = gForNgn(MILESTONE_NGN, rate);
    const record: MilestoneRecord = {
      referrer, milestone: n, friends: n * MILESTONE_FRIENDS, amountNgn: MILESTONE_NGN,
      amountG, ngnPerG: rate, status: "sending", txHash: null, at: Date.now(), paidAt: null,
    };
    const claimed = await redis.set(milestoneKey(referrer, n), record, { nx: true, ex: 5 * YEAR_S });
    if (claimed === null) {
      // Another run owns this one (paid, or stuck "sending" for a human to check).
      await redis.incrby(monthKey(m), -MILESTONE_NGN).catch(() => {});
      await redis.sadd(milestoneSetKey(referrer), String(n)).catch(() => {});
      continue;
    }

    let broadcast: `0x${string}` | null = null;
    try {
      const wei = parseEther(String(amountG));
      const balance = (await pc.readContract({ address: GDOLLAR_CONTRACT, abi: GDOLLAR_ABI, functionName: "balanceOf", args: [account.address] })) as bigint;
      if (balance < wei) throw Object.assign(new Error("treasury-low"), { treasuryLow: true });
      const { request } = await pc.simulateContract({
        account, address: GDOLLAR_CONTRACT, abi: GDOLLAR_ABI, functionName: "transfer",
        args: [referrer as `0x${string}`, wei],
      });
      broadcast = await wallet.writeContract(request);
      const done: MilestoneRecord = { ...record, status: "paid", txHash: broadcast, paidAt: Date.now() };
      await redis.set(milestoneKey(referrer, n), done, { ex: 5 * YEAR_S });
      await redis.sadd(milestoneSetKey(referrer), String(n));
      await redis.incr("referral-milestone:paid:count").catch(() => {});
      await redis.incrby("referral-milestone:paid:g", amountG).catch(() => {});
      paid.push(n);
      txHashes.push(broadcast);
    } catch (e) {
      if (!broadcast) {
        // Nothing left the treasury: release the claim and the budget.
        await redis.del(milestoneKey(referrer, n)).catch(() => {});
        await redis.incrby(monthKey(m), -MILESTONE_NGN).catch(() => {});
        if ((e as { treasuryLow?: boolean }).treasuryLow) return { status: "waiting", reason: "treasury-low" };
        return { status: "failed", error: e instanceof Error ? e.message : "Transfer failed" };
      }
      // Broadcast but we couldn't record it: keep "sending" with the hash so a
      // human can confirm it. Never retried automatically.
      await redis.set(milestoneKey(referrer, n), { ...record, txHash: broadcast }, { ex: 5 * YEAR_S }).catch(() => {});
      await redis.sadd(milestoneSetKey(referrer), String(n)).catch(() => {});
    }
  }

  if (milestonesDue(counted, [...done, ...paid]).length === 0) await redis.srem(OWED_SET, referrer).catch(() => {});
  return paid.length ? { status: "paid", milestones: paid, txHashes } : { status: "nothing-due" };
}

/** Retry everyone who is owed a milestone. Called by the referral cron. */
export async function sweepOwedMilestones(limit = 25): Promise<Record<string, number>> {
  if (!payoutsEnabled()) return { off: 1 };
  const referrers = (await redis.smembers(OWED_SET)).slice(0, limit);
  const tally: Record<string, number> = { referrers: referrers.length };
  for (const r of referrers) {
    const out = await payReferralMilestones(r).catch((e) => ({ status: "failed", error: String(e) }) as PayoutOutcome);
    const k = out.status === "waiting" ? `waiting:${out.reason}` : out.status;
    tally[k] = (tally[k] ?? 0) + 1;
  }
  return tally;
}

/** A referrer's progress, for ops and for their own card. */
export async function milestoneProgress(referrerAddress: string): Promise<{ counted: number; nextAt: number; paid: MilestoneRecord[] }> {
  const referrer = referrerAddress.toLowerCase();
  const [counted, done] = await Promise.all([
    redis.smembers(creditedSetKey(referrer)).then((s) => s.length),
    redis.smembers(milestoneSetKey(referrer)).then((s) => s.map(Number)),
  ]);
  const paid = (await Promise.all(done.map((n) => redis.get<MilestoneRecord>(milestoneKey(referrer, n)).catch(() => null))))
    .filter((r): r is MilestoneRecord => !!r)
    .sort((a, b) => a.milestone - b.milestone);
  return { counted, nextAt: (Math.floor(counted / MILESTONE_FRIENDS) + 1) * MILESTONE_FRIENDS, paid };
}
