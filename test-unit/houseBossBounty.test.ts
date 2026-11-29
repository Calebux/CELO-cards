import { test } from "node:test";
import assert from "node:assert/strict";
import { bountyClaimableState } from "../app/lib/houseReward";
import {
  houseBossBountyLiveOn,
  HOUSE_BOSS_BOUNTY_PER_WINNER_GDOLLAR,
  HOUSE_BOSS_BOUNTY_POOL_GDOLLAR,
} from "../app/lib/houseRewardConfig";

const approved = { status: "verified" as const, rewardCode: "HOUSE-ABC123", rewardUsd: 0, rewardGdollar: HOUSE_BOSS_BOUNTY_PER_WINNER_GDOLLAR };

test("bounty: 150,000 G$ split ten ways, live from 2026-11-29", () => {
  assert.equal(HOUSE_BOSS_BOUNTY_PER_WINNER_GDOLLAR, 15_000);
  assert.equal(houseBossBountyLiveOn("2026-11-28"), false);
  assert.equal(houseBossBountyLiveOn("2026-11-29"), true);
});

test("bounty claim: approved web win pays; pending, MiniPay, claimed and empty pool do not", () => {
  const base = { alreadyClaimed: false, paidGdollar: 0, isMiniPay: false };
  assert.deepEqual(bountyClaimableState({ ...base, record: approved }), { claimable: true });
  assert.equal(bountyClaimableState({ ...base, record: { ...approved, status: "pending", rewardCode: "" } }).claimable, false);
  assert.deepEqual(bountyClaimableState({ ...base, record: approved, isMiniPay: true }), { claimable: false, reason: "minipay" });
  assert.deepEqual(bountyClaimableState({ ...base, record: approved, alreadyClaimed: true }), { claimable: false, reason: "already-claimed" });
  // The tenth share fits; an eleventh does not.
  assert.equal(bountyClaimableState({ ...base, record: approved, paidGdollar: HOUSE_BOSS_BOUNTY_POOL_GDOLLAR - 15_000 }).claimable, true);
  assert.deepEqual(bountyClaimableState({ ...base, record: approved, paidGdollar: HOUSE_BOSS_BOUNTY_POOL_GDOLLAR }), { claimable: false, reason: "pool-empty" });
  // A win from before the bounty (no G$ flag) is not a bounty win.
  assert.deepEqual(bountyClaimableState({ ...base, record: { ...approved, rewardGdollar: undefined } }), { claimable: false, reason: "no-win" });
});
