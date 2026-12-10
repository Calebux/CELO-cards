import assert from "node:assert/strict";
import test from "node:test";
import { milestonesDue, gForNgn, MILESTONE_FRIENDS, MILESTONE_NGN } from "../app/lib/referralPayout";

test("payout: ₦500 a friend, paid per 10", () => {
  assert.equal(MILESTONE_FRIENDS, 10);
  assert.equal(MILESTONE_NGN / MILESTONE_FRIENDS, 500);
});

test("payout: nothing until the 10th counted friend", () => {
  assert.deepEqual(milestonesDue(9, []), []);
  assert.deepEqual(milestonesDue(10, []), [1]);
});

test("payout: paid milestones are never due again", () => {
  assert.deepEqual(milestonesDue(25, [1]), [2]);
  assert.deepEqual(milestonesDue(25, [1, 2]), []);
});

test("payout: a missed milestone is still paid, lowest first", () => {
  assert.deepEqual(milestonesDue(31, [2]), [1, 3]);
});

test("payout: G$ rounds up to 100 and always clears GoodCash's 5,060 G$ minimum", () => {
  // At ₦0.1533 per G$ (2026-12-10): ₦5,000 ≈ 32,616 G$ → 32,700.
  assert.equal(gForNgn(5000, 0.1533), 32700);
  assert.ok(gForNgn(5000, 0.5) >= 5060, "even if G$ triples in price");
  assert.throws(() => gForNgn(5000, 0));
});
