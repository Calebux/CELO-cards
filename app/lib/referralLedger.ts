// Server only. How an applied referral code becomes a COUNTED referral.
//
// Modelled on GoodDrops' referral ledger. It used to count the moment a wallet
// connected with a code: both sides got their points on the spot, and nobody
// checked if the invited person was a real, new player. Now it runs in three steps:
//
//   1. PENDING  applyReferral records who invited whom and when (referredAt),
//               and adds the invitee to the pending set. No points yet.
//   2. SETTLE   The pending invite is checked whenever there is a reason to (the
//               invitee finishes a match, either side opens their referral
//               card, the cron sweep) and counts the moment every rule holds.
//               Nothing depends on the invitee keeping the app open.
//   3. CREDIT   Written once with SET NX, then the points are paid.
//
// A referral counts when the invitee:
//   • is a verified GoodDollar human (one face, one identity);
//   • is not the referrer under another wallet (identity roots differ);
//   • has finished a match (a player, not a bare connect);
//   • is NEW: their first match was no earlier than NEW_PLAYER_WINDOW_MS before
//     they took the invite, so an existing player can't be "referred" for points;
//   • has not already been counted for anyone, on any wallet (first per identity
//     root wins).
//
// "waiting" is never an error: the invite will be checked again later.
// "rejected" is final: the invite leaves the pending set and is never paid.

import { createPublicClient, http, type PublicClient } from "viem";
import { celo } from "viem/chains";
import { redis } from "./redis";
import { resolveGoodDollarIdentity } from "./gooddollar";
import { getMatchHistory, recordMatchResult, type ServerMatchRecord } from "./leaderboard";
import type { ReferralData } from "./referral";

/** Points for the person who invited, paid when the referral counts. */
export const REFERRAL_POINTS_REFERRER = 100;
/** Points for the person who was invited, paid at the same moment. */
export const REFERRAL_POINTS_REFEREE = 50;

/** An invite that hasn't counted after this long is dropped. */
export const PENDING_TTL_MS = 30 * 24 * 60 * 60 * 1000;
/** "New": first match no earlier than this before taking the invite. */
export const NEW_PLAYER_WINDOW_MS = 3 * 24 * 60 * 60 * 1000;
/** match history keeps the newest 50; a full list means older matches were cut. */
export const HISTORY_CAP = 50;

const YEAR_S = 365 * 24 * 60 * 60;
export const PENDING_SET = "referral:pending"; // zset: referee → referredAt
const creditedKey = (referee: string) => `referral:credited:${referee}`;
const creditedRootKey = (root: string) => `referral:credited-root:${root}`;
const rejectedKey = (referee: string) => `referral:rejected:${referee}`;
export const creditedSetKey = (referrer: string) => `referral:credited-set:${referrer.toLowerCase()}`;
const referralKey = (addr: string) => `referral:${addr}`;

export type WaitReason = "not-verified" | "no-match" | "read-failed";
export type RejectReason = "same-identity" | "not-new" | "expired" | "already-counted";

export type CreditedReferral = {
  referee: string;
  referrer: string;
  refereeRoot: string;
  referrerRoot: string;
  referredAt: number;
  creditedAt: number;
  referrerPoints: number;
  refereePoints: number;
};

export type SettleResult =
  | { status: "credited"; record: CreditedReferral; alreadyCredited: boolean }
  | { status: "waiting"; reason: WaitReason }
  | { status: "rejected"; reason: RejectReason }
  /** Applied before this ledger existed: points were paid at apply time. */
  | { status: "legacy" }
  | { status: "no-referrer" };

/** Everything the rules look at, gathered before deciding. */
export type ReferralFacts = {
  now: number;
  referredAt: number;
  refereeVerified: boolean;
  refereeRoot: string;
  referrerRoot: string;
  /** Times (ms) of the invitee's finished matches still on record. */
  matchTimes: number[];
  /** true when the history list is full, so older matches may be missing. */
  historyTruncated: boolean;
};

export type Decision =
  | { status: "count" }
  | { status: "waiting"; reason: WaitReason }
  | { status: "rejected"; reason: RejectReason };

/**
 * The rules, with no I/O, so each one is tested on its own.
 * Order matters: final refusals first, then the things that can still change.
 */
export function decideReferral(f: ReferralFacts): Decision {
  // Same person under another wallet. Only knowable once the invitee is
  // verified (an unverified wallet keys on its own address), so it is checked
  // again on every pass until then.
  if (f.refereeVerified && f.refereeRoot === f.referrerRoot) return { status: "rejected", reason: "same-identity" };

  // Already a player before taking the invite. A truncated history means
  // older matches were dropped, so they are not new whatever the list says.
  if (f.historyTruncated) return { status: "rejected", reason: "not-new" };
  if (f.matchTimes.length) {
    const first = Math.min(...f.matchTimes);
    if (first < f.referredAt - NEW_PLAYER_WINDOW_MS) return { status: "rejected", reason: "not-new" };
  }

  const ready = f.refereeVerified && f.matchTimes.length > 0;
  if (!ready && f.now - f.referredAt > PENDING_TTL_MS) return { status: "rejected", reason: "expired" };
  if (!f.refereeVerified) return { status: "waiting", reason: "not-verified" };
  if (!f.matchTimes.length) return { status: "waiting", reason: "no-match" };
  return { status: "count" };
}

/** What settle needs from the outside world. Injected so it can be tested. */
export type LedgerDeps = {
  /** Throws when the chain can't be read: never guess. */
  identity(address: string): Promise<{ isVerified: boolean; identityKey: string }>;
  history(address: string): Promise<ServerMatchRecord[]>;
  awardPoints(address: string, points: number): Promise<void>;
  now(): number;
};

function defaultClient(): PublicClient {
  return createPublicClient({
    chain: celo,
    transport: http(process.env.CELO_RPC_URL ?? "https://forno.celo.org"),
  }) as PublicClient;
}

export function defaultLedgerDeps(client: PublicClient = defaultClient()): LedgerDeps {
  return {
    identity: (address) => resolveGoodDollarIdentity(client, address),
    history: getMatchHistory,
    // Bonus points, not a match: no win or loss is recorded.
    awardPoints: (address, points) =>
      recordMatchResult({ playerAddress: address, won: false, pointsEarned: points, leaderboard: "casual", countsAsMatch: false }),
    now: () => Date.now(),
  };
}

async function reject(referee: string, reason: RejectReason): Promise<SettleResult> {
  await redis.set(rejectedKey(referee), { reason, at: Date.now() }, { ex: YEAR_S }).catch(() => {});
  await redis.zrem(PENDING_SET, referee).catch(() => {});
  return { status: "rejected", reason };
}

/**
 * Check one invitee's pending referral and count it if every rule holds.
 * Idempotent and safe to call at any time, from anywhere, as often as you like.
 */
export async function settleReferral(refereeAddress: string, deps: LedgerDeps = defaultLedgerDeps()): Promise<SettleResult> {
  const referee = refereeAddress.toLowerCase();

  const credited = await redis.get<CreditedReferral>(creditedKey(referee));
  if (credited) return { status: "credited", record: credited, alreadyCredited: true };
  const rejected = await redis.get<{ reason: RejectReason }>(rejectedKey(referee));
  if (rejected) return { status: "rejected", reason: rejected.reason };

  const data = await redis.get<ReferralData>(referralKey(referee));
  if (!data?.referredBy) return { status: "no-referrer" };
  if (!data.referredAt) return { status: "legacy" };
  const referrer = data.referredBy.toLowerCase();

  let refereeId, referrerId, history;
  try {
    [refereeId, referrerId, history] = await Promise.all([
      deps.identity(referee),
      deps.identity(referrer),
      deps.history(referee),
    ]);
  } catch {
    return { status: "waiting", reason: "read-failed" };
  }

  const decision = decideReferral({
    now: deps.now(),
    referredAt: data.referredAt,
    refereeVerified: refereeId.isVerified,
    refereeRoot: refereeId.identityKey,
    referrerRoot: referrerId.identityKey,
    matchTimes: history.map((m) => Date.parse(m.date)).filter(Number.isFinite),
    historyTruncated: history.length >= HISTORY_CAP,
  });
  if (decision.status === "waiting") return decision;
  if (decision.status === "rejected") return reject(referee, decision.reason);

  // One count per human: another wallet of this person may already have
  // been counted, for this referrer or for someone else.
  const rootWon = await redis.set(creditedRootKey(refereeId.identityKey), referee, { nx: true, ex: YEAR_S });
  if (rootWon === null) {
    const holder = await redis.get<string>(creditedRootKey(refereeId.identityKey));
    if (holder !== referee) return reject(referee, "already-counted");
  }

  const record: CreditedReferral = {
    referee,
    referrer,
    refereeRoot: refereeId.identityKey,
    referrerRoot: referrerId.identityKey,
    referredAt: data.referredAt,
    creditedAt: deps.now(),
    referrerPoints: REFERRAL_POINTS_REFERRER,
    refereePoints: REFERRAL_POINTS_REFEREE,
  };
  // NX: two settles racing (match finish + cron) must not both pay.
  const won = await redis.set(creditedKey(referee), record, { nx: true, ex: YEAR_S });
  if (won === null) {
    const existing = await redis.get<CreditedReferral>(creditedKey(referee));
    return { status: "credited", record: existing ?? record, alreadyCredited: true };
  }
  await redis.zrem(PENDING_SET, referee).catch(() => {});
  // The referrer's counted friends: what the G$ milestones are paid against.
  await redis.sadd(creditedSetKey(referrer), referee).catch(() => {});

  await Promise.all([
    deps.awardPoints(referrer, REFERRAL_POINTS_REFERRER).catch(() => {}),
    deps.awardPoints(referee, REFERRAL_POINTS_REFEREE).catch(() => {}),
    bumpBonus(referrer, REFERRAL_POINTS_REFERRER),
    bumpBonus(referee, REFERRAL_POINTS_REFEREE),
  ]);
  await redis.incr("referral:credited:count").catch(() => {});
  // A new counted friend may complete a milestone of 10: pay it now if so.
  await import("./referralPayout").then((m) => m.payReferralMilestones(referrer)).catch(() => {});
  return { status: "credited", record, alreadyCredited: false };
}

/** Keep the referral card's "bonus points" in step with what was paid. */
async function bumpBonus(address: string, points: number): Promise<void> {
  try {
    const data = await redis.get<ReferralData>(referralKey(address));
    if (!data) return;
    data.totalBonusEarned = (data.totalBonusEarned ?? 0) + points;
    await redis.set(referralKey(address), data, { ex: YEAR_S });
  } catch {
    // The leaderboard points above are what count; this is display only.
  }
}

/** Is this wallet waiting on a referral? One cheap read, no chain calls. */
export async function hasPendingReferral(address: string): Promise<boolean> {
  return (await redis.zscore(PENDING_SET, address.toLowerCase()).catch(() => null)) !== null;
}

/** Settle only if pending; the cheap guard for hot paths like match finish. */
export async function settleIfPending(address: string): Promise<SettleResult | null> {
  if (!(await hasPendingReferral(address))) return null;
  return settleReferral(address);
}

/** The cron sweep: oldest invites first, a bounded batch per run. */
export async function sweepPendingReferrals(limit = 100): Promise<Record<string, number>> {
  const referees = await redis.zrange<string>(PENDING_SET, 0, limit - 1);
  const tally: Record<string, number> = { checked: referees.length };
  const deps = defaultLedgerDeps();
  for (const referee of referees) {
    const r = await settleReferral(referee, deps).catch(() => ({ status: "waiting", reason: "read-failed" }) as SettleResult);
    const key = r.status === "waiting" || r.status === "rejected" ? `${r.status}:${r.reason}` : r.status;
    tally[key] = (tally[key] ?? 0) + 1;
    // Left the pending set some other way (legacy record, record gone).
    if (r.status === "legacy" || r.status === "no-referrer") await redis.zrem(PENDING_SET, referee).catch(() => {});
  }
  return tally;
}

/** What the invitee's own card shows about their invite. */
export async function referralStatus(address: string): Promise<"none" | "pending" | "counted" | "not-counted"> {
  const addr = address.toLowerCase();
  if (await redis.get(creditedKey(addr))) return "counted";
  if (await redis.get(rejectedKey(addr))) return "not-counted";
  if (await hasPendingReferral(addr)) return "pending";
  return "none";
}

/**
 * How a referrer's invites stand. Anything neither pending nor refused has
 * counted: that includes legacy referrals, which were paid when applied.
 */
export async function referrerCounts(referrals: string[]): Promise<{ counted: number; pending: number; notCounted: number }> {
  const rows = await Promise.all(
    referrals.map(async (r) => {
      const [p, x] = await Promise.all([
        redis.zscore(PENDING_SET, r).catch(() => null),
        redis.get(rejectedKey(r)).catch(() => null),
      ]);
      return p !== null ? "pending" : x ? "not" : "counted";
    }),
  );
  const pending = rows.filter((r) => r === "pending").length;
  const notCounted = rows.filter((r) => r === "not").length;
  return { counted: rows.length - pending - notCounted, pending, notCounted };
}

/** A referrer's invites that are still pending: settled when they open their card. */
export async function pendingAmong(referrals: string[]): Promise<string[]> {
  const scores = await Promise.all(referrals.map((r) => redis.zscore(PENDING_SET, r).catch(() => null)));
  return referrals.filter((_, i) => scores[i] !== null);
}
