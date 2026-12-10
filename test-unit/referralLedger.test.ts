import assert from "node:assert/strict";
import test from "node:test";
import { decideReferral, NEW_PLAYER_WINDOW_MS, PENDING_TTL_MS, type ReferralFacts } from "../app/lib/referralLedger";

// Only the pure rules are tested here: settleReferral writes to Redis, and the
// unit suite runs with the real .env.local.
const DAY = 24 * 60 * 60 * 1000;
const T = Date.parse("2026-12-10T12:00:00Z");

function facts(over: Partial<ReferralFacts> = {}): ReferralFacts {
  return {
    now: T + DAY,
    referredAt: T,
    refereeVerified: true,
    refereeRoot: "0xroot-b",
    referrerRoot: "0xroot-a",
    matchTimes: [T + 60_000],
    historyTruncated: false,
    ...over,
  };
}

test("ledger: verified, new invitee with a finished match counts", () => {
  assert.deepEqual(decideReferral(facts()), { status: "count" });
});

test("ledger: unverified invitee waits, never counts", () => {
  assert.deepEqual(decideReferral(facts({ refereeVerified: false, refereeRoot: "0xwallet" })), { status: "waiting", reason: "not-verified" });
});

test("ledger: verified invitee who hasn't finished a match waits", () => {
  assert.deepEqual(decideReferral(facts({ matchTimes: [] })), { status: "waiting", reason: "no-match" });
});

test("ledger: the referrer's own second wallet is refused for good", () => {
  assert.deepEqual(decideReferral(facts({ refereeRoot: "0xroot-a" })), { status: "rejected", reason: "same-identity" });
});

test("ledger: someone already playing before the invite is not new", () => {
  const before = T - NEW_PLAYER_WINDOW_MS - 1;
  assert.deepEqual(decideReferral(facts({ matchTimes: [before, T + 1] })), { status: "rejected", reason: "not-new" });
});

test("ledger: a match within the 3-day window before the invite still counts as new", () => {
  assert.deepEqual(decideReferral(facts({ matchTimes: [T - 2 * DAY] })), { status: "count" });
});

test("ledger: a full (truncated) match history is not new", () => {
  assert.deepEqual(decideReferral(facts({ historyTruncated: true })), { status: "rejected", reason: "not-new" });
});

test("ledger: an invite that never qualified expires after 30 days", () => {
  const late = T + PENDING_TTL_MS + 1;
  assert.deepEqual(decideReferral(facts({ now: late, refereeVerified: false })), { status: "rejected", reason: "expired" });
});

test("ledger: an invitee who qualified, checked late, still counts", () => {
  // The cron may first see them after 30 days; they did everything in time
  // as far as we can tell, so they are not punished for our delay.
  assert.deepEqual(decideReferral(facts({ now: T + PENDING_TTL_MS + DAY })), { status: "count" });
});

test("ledger: an unverified invitee is never refused as same-identity", () => {
  // Unverified wallets key on their own address; a match there means nothing yet.
  assert.deepEqual(
    decideReferral(facts({ refereeVerified: false, refereeRoot: "0xroot-a" })),
    { status: "waiting", reason: "not-verified" },
  );
});
