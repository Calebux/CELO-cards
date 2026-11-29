import { test } from "node:test";
import assert from "node:assert/strict";
import { previousWeekStartUTC, weekStartUTC, weeklyResetAt } from "../app/lib/weeklyLadder";
import { CARDS } from "../app/lib/gameData";
import { getMoveSpec, hasHandTunedMove } from "../app/lib/cardMoves";

test("weekly ladder weeks run Monday 00:00 UTC to Monday 00:00 UTC", () => {
  assert.equal(weekStartUTC(new Date("2026-11-29T23:59:59Z")), "2026-11-23"); // Sunday night
  assert.equal(weekStartUTC(new Date("2026-11-30T00:00:00Z")), "2026-11-30"); // Monday midnight
  assert.equal(weekStartUTC(new Date("2027-01-01T12:00:00Z")), "2026-12-28"); // across the year
  assert.equal(previousWeekStartUTC(new Date("2026-11-30T00:00:00Z")), "2026-11-23");
  assert.equal(new Date(weeklyResetAt(new Date("2026-11-29T10:00:00Z"))).toISOString(), "2026-11-30T00:00:00.000Z");
});

test("every card has its own hand-tuned move signature", () => {
  const seen = new Set<string>();
  for (const card of CARDS) {
    assert.ok(hasHandTunedMove(card.id), `${card.id} has no hand-tuned move`);
    const m = getMoveSpec(card);
    const key = `${m.pattern}|${m.color}|${m.angle}|${m.count}|${m.reverse ?? false}|${m.tempo ?? 1}`;
    assert.ok(!seen.has(key), `${card.id} duplicates another card's signature`);
    seen.add(key);
  }
});
