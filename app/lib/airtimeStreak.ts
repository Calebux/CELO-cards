import { randomBytes } from "node:crypto";
import { createPublicClient, http } from "viem";
import { celo } from "viem/chains";
import { redis } from "./redis";
import { hasActivePass } from "./freeGames";
import { IDENTITY_CONTRACT, IDENTITY_ABI, UBISCHEME_CONTRACT, UBISCHEME_ABI } from "./gooddollar";
import { airtimeStatus, buyAirtime, createAirtimeReference, type Network, type TopupResult } from "./falconpay";

// Airtime for coming back.
//
// Retention is the problem this exists for: ~1% week over week, and 414 of 423
// House players only ever played on one day. The old daily bounty paid the top
// three, which rewarded the few strong players and gave everyone else no reason
// to return. This pays for RETURNING — a play streak of finished VS House
// matches on consecutive Lagos days — at small milestones, in Nigerian airtime.
//
// The controls:
//   - A day counts only when a House match SETTLES on the server, never a tap.
//   - Each milestone pays once per GoodDollar identity root, so linked wallets
//     and bot wallets cannot collect twice. No verification, no reward.
//   - Claiming needs a confirmed player session: a gameplay session is not
//     proof of the wallet, and this is money.
//   - Nigeria only, enforced by the phone number itself — FalconPay can only
//     deliver to a Nigerian network.
//   - A human presses Send on the ops page. Nothing pays automatically yet.

export type Milestone = { day: number; ngn: number };

const DEFAULT_MILESTONES: Milestone[] = [{ day: 2, ngn: 100 }, { day: 3, ngn: 200 }, { day: 7, ngn: 500 }];

/** AIRTIME_MILESTONES="2:100,3:200,7:500" overrides the default ladder. */
export function airtimeMilestones(): Milestone[] {
  const raw = process.env.AIRTIME_MILESTONES?.trim();
  if (!raw) return DEFAULT_MILESTONES;
  const parsed = raw.split(",").map((part) => {
    const [d, n] = part.split(":").map((x) => Number(x.trim()));
    return { day: d, ngn: n };
  }).filter((m) => Number.isInteger(m.day) && m.day >= 2 && Number.isFinite(m.ngn) && m.ngn >= 50 && m.ngn <= 5000);
  return parsed.length ? parsed.sort((a, b) => a.day - b.day) : DEFAULT_MILESTONES;
}

// ── Welcome airtime ──────────────────────────────────────────────────────────
// A one-off reward for NEW GoodDollar verifiers who claim G$ and buy a season
// pass. "New" means first verified on or after WELCOME_VERIFIED_SINCE; renewing
// an old verification does not count. Stored as
// milestone 1 (streak milestones start at day 2), so it shares the claim key,
// phone checks, daily cap and ops queue. It never depends on voting: the vote
// prompt is a separate ask, and paying for votes would break GoodBuilders rules.
export const WELCOME_MILESTONE = 1;

/** The day welcome airtime launched, midnight in Lagos. */
export const WELCOME_VERIFIED_SINCE = Date.parse("2026-12-02T00:00:00+01:00");

/** AIRTIME_WELCOME_NGN overrides the ₦100 default; 0 turns the welcome reward off. */
export function airtimeWelcomeNgn(): number {
  const n = Number(process.env.AIRTIME_WELCOME_NGN ?? 100);
  return Number.isFinite(n) && n >= 0 && n <= 5000 ? n : 100;
}

export function airtimeRewardsEnabled(): boolean {
  return process.env.AIRTIME_REWARDS_ENABLED === "true";
}

/** The play-streak ladder has its own switch, so the welcome reward can run alone. */
export function airtimeStreakEnabled(): boolean {
  return airtimeRewardsEnabled() && process.env.AIRTIME_STREAK_ENABLED === "true";
}

/** Total NGN the ops page may send per Lagos day. */
export function airtimeDailyCapNgn(): number {
  const n = Number(process.env.AIRTIME_DAILY_CAP_NGN ?? 10_000);
  return Number.isFinite(n) && n > 0 ? n : 10_000;
}

/** The calendar day in Lagos (UTC+1, no DST) — the programme is Nigeria-only. */
export function lagosDay(at: number = Date.now()): string {
  return new Date(at + 3_600_000).toISOString().slice(0, 10);
}

function previousDay(day: string): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
}

export type PlayStreak = { count: number; lastDay: string; longest: number };

const streakKey = (a: string) => `playstreak:${a}`;
const reachedKey = (a: string) => `airtime:reached:${a}`;
const walletClaimsKey = (a: string) => `airtime:wallet-claims:${a}`;
const claimKey = (root: string, day: number) => `airtime:claim:${root}:${day}`;
const rewardKey = (id: string) => `airtime:reward:${id}`;
const phoneKey = (phone: string) => `airtime:phone:${phone}`;
const spentKey = (day: string) => `airtime:spent:${day}`;
const lockKey = (id: string) => `airtime:lock:${id}`;
const REWARDS_LIST = "airtime:rewards";
const STREAK_TTL = 60 * 60 * 24 * 90;

export async function getPlayStreak(address: string): Promise<PlayStreak> {
  return (await redis.get<PlayStreak>(streakKey(address.toLowerCase()))) ?? { count: 0, lastDay: "", longest: 0 };
}

/**
 * Called once per SETTLED VS House match. Advances the streak at most once per
 * Lagos day and, while the programme is on, marks any milestone just reached.
 * Best-effort: the caller must never fail a match over this.
 */
export async function recordPlayDay(address: string, at: number = Date.now()): Promise<PlayStreak> {
  const addr = address.toLowerCase();
  const today = lagosDay(at);
  const current = await getPlayStreak(addr);
  if (current.lastDay === today) return current;
  const count = current.lastDay === previousDay(today) ? current.count + 1 : 1;
  const next: PlayStreak = { count, lastDay: today, longest: Math.max(count, current.longest) };
  await redis.set(streakKey(addr), next, { ex: STREAK_TTL });
  if (airtimeStreakEnabled()) {
    for (const m of airtimeMilestones()) {
      if (count >= m.day) await redis.hsetnx(reachedKey(addr), String(m.day), at);
    }
  }
  return next;
}

export type AirtimeRewardStatus = "queued" | "sending" | "pending" | "sent" | "failed" | "waived";

export type AirtimeReward = {
  id: string;
  address: string;
  root: string;
  milestone: number;
  amountNgn: number;
  /** Held only until the airtime is sent or the reward is waived. */
  phone: string | null;
  phoneLast4: string;
  network: Network;
  status: AirtimeRewardStatus;
  reference?: string;
  attempts: number;
  providerStatus?: string;
  message?: string;
  createdAt: number;
  updatedAt: number;
  sentAt?: number;
  by?: string;
};

export type PlayerAirtimeView = {
  enabled: boolean;
  today: string;
  streak: PlayStreak & { playedToday: boolean; alive: boolean };
  milestones: { day: number; ngn: number; reached: boolean; claim: { status: AirtimeRewardStatus } | null }[];
  /** Null when the reward is off, or this person first verified before it began. Rechecked on claim. */
  welcome: { ngn: number; hasPass: boolean; claim: { status: AirtimeRewardStatus } | null } | null;
};

export async function playerAirtimeView(address: string): Promise<PlayerAirtimeView> {
  const addr = address.toLowerCase();
  const today = lagosDay();
  const [streak, reached, claims] = await Promise.all([
    getPlayStreak(addr),
    redis.hgetall<Record<string, string>>(reachedKey(addr)).then((r) => r ?? {}),
    redis.hgetall<Record<string, string>>(walletClaimsKey(addr)).then((r) => r ?? {}),
  ]);
  const ids = Object.values(claims);
  const records = ids.length ? await redis.mget<AirtimeReward>(...ids.map(rewardKey)) : [];
  const byId = new Map(ids.map((id, i) => [id, records[i]]));
  const alive = streak.lastDay === today || streak.lastDay === previousDay(today);
  const welcomeId = claims[String(WELCOME_MILESTONE)];
  const welcomeRecord = welcomeId ? byId.get(welcomeId) : null;
  let welcome: PlayerAirtimeView["welcome"] = null;
  if (airtimeRewardsEnabled() && airtimeWelcomeNgn() > 0) {
    if (welcomeRecord) {
      welcome = { ngn: airtimeWelcomeNgn(), hasPass: true, claim: { status: welcomeRecord.status } };
    } else if (!(await verifiedBeforeWelcome(addr))) {
      welcome = { ngn: airtimeWelcomeNgn(), hasPass: await hasActivePass(addr), claim: null };
    }
  }
  return {
    enabled: airtimeStreakEnabled(),
    today,
    streak: { ...streak, count: alive ? streak.count : 0, playedToday: streak.lastDay === today, alive },
    milestones: airtimeMilestones().map((m) => {
      const id = claims[String(m.day)];
      const record = id ? byId.get(id) : null;
      return { day: m.day, ngn: m.ngn, reached: Boolean(reached[String(m.day)]), claim: record ? { status: record.status } : null };
    }),
    welcome,
  };
}

const ZERO = "0x0000000000000000000000000000000000000000";

async function identityRoot(address: string): Promise<string | null> {
  const client = createPublicClient({ chain: celo, transport: http(process.env.NEXT_PUBLIC_ALCHEMY_RPC_URL ?? "https://forno.celo.org") });
  const root = await client.readContract({
    address: IDENTITY_CONTRACT,
    abi: IDENTITY_ABI,
    functionName: "getWhitelistedRoot",
    args: [address as `0x${string}`],
  });
  return typeof root === "string" && root !== ZERO ? root.toLowerCase() : null;
}

/** Epoch ms when this identity was first verified; 0 when it never was. */
async function firstVerifiedAt(account: string): Promise<number> {
  const client = createPublicClient({ chain: celo, transport: http(process.env.NEXT_PUBLIC_ALCHEMY_RPC_URL ?? "https://forno.celo.org") });
  const identity = await client.readContract({
    address: IDENTITY_CONTRACT,
    abi: IDENTITY_ABI,
    functionName: "identities",
    args: [account as `0x${string}`],
  });
  return Number(identity[1]) * 1000;
}

/**
 * Display only: hides the offer from people who can never collect it. A failed
 * read keeps the offer visible; claimAirtimeReward makes the real decision.
 */
async function verifiedBeforeWelcome(address: string): Promise<boolean> {
  try {
    const first = await firstVerifiedAt((await identityRoot(address)) ?? address);
    return first > 0 && first < WELCOME_VERIFIED_SINCE;
  } catch {
    return false;
  }
}

/** A verified wallet with nothing left to claim today has claimed G$ today. */
async function hasClaimedGdToday(address: string): Promise<boolean> {
  const client = createPublicClient({ chain: celo, transport: http(process.env.NEXT_PUBLIC_ALCHEMY_RPC_URL ?? "https://forno.celo.org") });
  const entitlement = await client.readContract({
    address: UBISCHEME_CONTRACT,
    abi: UBISCHEME_ABI,
    functionName: "checkEntitlement",
    args: [address as `0x${string}`],
  });
  return entitlement === 0n;
}

export class AirtimeError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}

/** Queue a reward for a milestone this wallet reached. Needs a confirmed session (checked by the route). */
export async function claimAirtimeReward(input: { address: string; milestone: number; phone: string; network: Network }): Promise<AirtimeReward> {
  if (!airtimeRewardsEnabled()) throw new AirtimeError("Airtime rewards are not running right now.", 403);
  const addr = input.address.toLowerCase();
  const welcome = input.milestone === WELCOME_MILESTONE;
  const m = welcome
    ? (airtimeWelcomeNgn() > 0 ? { day: WELCOME_MILESTONE, ngn: airtimeWelcomeNgn() } : undefined)
    : airtimeMilestones().find((x) => x.day === input.milestone);
  if (!m) throw new AirtimeError("Unknown reward.", 400);
  if (!welcome) {
    if (!airtimeStreakEnabled()) throw new AirtimeError("Streak rewards are not running right now.", 403);
    const reached = await redis.hgetall<Record<string, string>>(reachedKey(addr));
    if (!reached?.[String(m.day)]) throw new AirtimeError(`Play ${m.day} days in a row to unlock this reward.`, 403);
  }

  let root: string | null;
  try {
    root = await identityRoot(addr);
  } catch {
    throw new AirtimeError("Couldn't check your GoodDollar verification. Please retry.", 503);
  }
  if (!root) throw new AirtimeError("Verify with GoodDollar to collect airtime rewards.", 403);
  if (welcome) {
    let first: number;
    try {
      first = await firstVerifiedAt(root);
    } catch {
      throw new AirtimeError("Couldn't check your GoodDollar verification. Please retry.", 503);
    }
    if (!(first >= WELCOME_VERIFIED_SINCE)) throw new AirtimeError("Welcome airtime is only for players who are new to GoodDollar verification.", 403);
  }
  if (welcome) {
    let claimedToday: boolean;
    try {
      claimedToday = await hasClaimedGdToday(addr);
    } catch {
      throw new AirtimeError("Couldn't check your G$ claim. Please retry.", 503);
    }
    if (!claimedToday) throw new AirtimeError("Claim your free G$ first, then collect your airtime.", 403);
  }
  // Pass records are only ever written for a verified payment.
  if (welcome && !(await hasActivePass(addr))) throw new AirtimeError("Buy a season pass first, then collect your airtime.", 403);

  const id = randomBytes(8).toString("hex");
  const taken = await redis.set(claimKey(root, m.day), id, { nx: true });
  if (!taken) throw new AirtimeError("This reward was already collected for your GoodDollar account.", 409);

  const now = Date.now();
  const reward: AirtimeReward = {
    id, address: addr, root, milestone: m.day, amountNgn: m.ngn,
    phone: input.phone, phoneLast4: input.phone.slice(-4), network: input.network,
    status: "queued", attempts: 0, createdAt: now, updatedAt: now,
  };
  await redis.set(rewardKey(id), reward);
  await redis.lpush(REWARDS_LIST, id);
  await redis.hset(walletClaimsKey(addr), { [String(m.day)]: id });
  await redis.sadd(phoneKey(input.phone), root);
  return reward;
}

export type OpsAirtimeRow = AirtimeReward & { identitiesOnPhone: number };

export async function listAirtimeRewards(limit = 300): Promise<OpsAirtimeRow[]> {
  const ids = await redis.lrange<string>(REWARDS_LIST, 0, limit - 1);
  if (!ids.length) return [];
  const records = (await redis.mget<AirtimeReward>(...ids.map(rewardKey))).filter((r): r is AirtimeReward => Boolean(r));
  const phones = [...new Set(records.map((r) => r.phone).filter((p): p is string => Boolean(p)))];
  const counts = new Map<string, number>();
  for (const p of phones) counts.set(p, (await redis.smembers(phoneKey(p))).length);
  return records.map((r) => ({ ...r, identitiesOnPhone: r.phone ? counts.get(r.phone) ?? 1 : 0 }));
}

async function save(reward: AirtimeReward): Promise<AirtimeReward> {
  reward.updatedAt = Date.now();
  await redis.set(rewardKey(reward.id), reward);
  return reward;
}

function settle(reward: AirtimeReward, result: TopupResult): AirtimeRewardStatus {
  reward.providerStatus = result.providerStatus;
  reward.message = result.message;
  if (result.state === "success") {
    reward.status = "sent";
    reward.sentAt = Date.now();
    reward.phone = null;
  } else if (result.state === "failed") {
    reward.status = "failed";
  } else {
    reward.status = "pending"; // pending, or not_found right after sending: keep checking, never re-buy
  }
  return reward.status;
}

async function withLock<T>(id: string, fn: () => Promise<T>): Promise<T> {
  const got = await redis.set(lockKey(id), "1", { nx: true, ex: 120 });
  if (!got) throw new AirtimeError("This reward is already being processed.", 409);
  try {
    return await fn();
  } finally {
    await redis.del(lockKey(id)).catch(() => 0);
  }
}

async function load(id: string): Promise<AirtimeReward> {
  if (!/^[0-9a-f]{16}$/.test(id)) throw new AirtimeError("Unknown reward.", 400);
  const reward = await redis.get<AirtimeReward>(rewardKey(id));
  if (!reward) throw new AirtimeError("Unknown reward.", 404);
  return reward;
}

/**
 * Welcome airtime is rechecked when ops presses Send: rewards queued under older
 * rules, or whose pass has since expired, must not be paid. The reward stays
 * queued, so it can still be sent once the player has an active pass.
 */
async function assertWelcomeSendable(reward: AirtimeReward): Promise<void> {
  let first: number;
  try {
    first = await firstVerifiedAt(reward.root);
  } catch {
    throw new AirtimeError("Couldn't check this player's GoodDollar verification. Nothing was sent; please retry.", 503);
  }
  if (!(first >= WELCOME_VERIFIED_SINCE)) throw new AirtimeError("Not sent: this player is not a new GoodDollar verifier.", 403);
  if (!(await hasActivePass(reward.address))) throw new AirtimeError("Not sent: this player has no active season pass. Send it once they buy one.", 403);
}

/** Ops: buy the airtime. Only a queued reward, or one FalconPay confirmed failed, can be sent. */
export async function sendAirtimeReward(id: string, by: string): Promise<AirtimeReward> {
  return withLock(id, async () => {
    const reward = await load(id);
    if (reward.status !== "queued" && reward.status !== "failed") {
      throw new AirtimeError(`Cannot send a reward that is ${reward.status}.`, 409);
    }
    if (!reward.phone) throw new AirtimeError("No phone number is stored for this reward.", 409);
    if (reward.milestone === WELCOME_MILESTONE) await assertWelcomeSendable(reward);

    const day = lagosDay();
    const spent = await redis.incrby(spentKey(day), reward.amountNgn);
    await redis.expire(spentKey(day), 60 * 60 * 48);
    if (spent > airtimeDailyCapNgn()) {
      await redis.incrby(spentKey(day), -reward.amountNgn);
      throw new AirtimeError(`Today's airtime cap of ₦${airtimeDailyCapNgn().toLocaleString()} is reached.`, 429);
    }

    // The reference is saved BEFORE the purchase, so a crash mid-call leaves a
    // record that can be checked instead of a purchase nobody knows about.
    reward.reference = createAirtimeReference();
    reward.attempts += 1;
    reward.status = "sending";
    reward.by = by;
    await save(reward);

    const result = await buyAirtime({ network: reward.network, phone: reward.phone, amount: reward.amountNgn, reference: reward.reference });
    if (settle(reward, result) === "failed") await redis.incrby(spentKey(day), -reward.amountNgn);
    return save(reward);
  });
}

/** Ops: ask FalconPay what happened to a pending purchase. */
export async function checkAirtimeReward(id: string): Promise<AirtimeReward> {
  return withLock(id, async () => {
    const reward = await load(id);
    if ((reward.status !== "pending" && reward.status !== "sending") || !reward.reference) {
      throw new AirtimeError(`Nothing to check: the reward is ${reward.status}.`, 409);
    }
    const result = await airtimeStatus(reward.reference);
    const sentOn = lagosDay(reward.updatedAt);
    if (settle(reward, result) === "failed") await redis.incrby(spentKey(sentOn), -reward.amountNgn);
    return save(reward);
  });
}

/** Ops: will not be paid (e.g. a farmed phone number). The identity's claim stays used. */
export async function waiveAirtimeReward(id: string, by: string): Promise<AirtimeReward> {
  return withLock(id, async () => {
    const reward = await load(id);
    if (reward.status !== "queued" && reward.status !== "failed") {
      throw new AirtimeError(`Cannot waive a reward that is ${reward.status}.`, 409);
    }
    reward.status = "waived";
    reward.phone = null;
    reward.by = by;
    return save(reward);
  });
}
