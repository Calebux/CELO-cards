// The clean-run points award lives with the rule that decides it, so the banner
// and the scorer can never quote different numbers.
export { HOUSE_BOSS_POINTS_CLEAN as HOUSE_BOSS_POINTS } from "./houseBossRun";

// Prize amounts, kept dependency-free so client components can show them
// without pulling redis or viem into the bundle — the same split bountyConfig
// makes for the daily bounty.

/** Paid to one player for clearing the chamber. */
export const REWARD_USD = 5;
/** Everything the House Boss pool can ever pay, across all winners. */
export const POOL_PRIZE_USD = 50;

// ─────────────────────────────────────────────────────────────────────────────
// THE CASH PRIZE IS PAUSED.
//
// Dated rather than a boolean, for the reason the daily bounty learned the hard
// way: a win already recorded must keep the terms it was won under. Wins from
// this UTC day onward are worth points only and create no money liability;
// everything earned before it stays exactly as claimable as it was, and a claim
// already approved still pays.
//
// To resume: move this to a future day, or set it to null.
// ─────────────────────────────────────────────────────────────────────────────
export const HOUSE_BOSS_CASH_PAUSED_FROM: string | null = "2026-09-04";

/** Whether a win recorded on `day` carries the cash prize. */
export function houseBossCashPaysOn(day: string): boolean {
  return !HOUSE_BOSS_CASH_PAUSED_FROM || day < HOUSE_BOSS_CASH_PAUSED_FROM;
}

/** Whether the cash prize is running right now. */
export function houseBossCashPaused(at: number = Date.now()): boolean {
  return !houseBossCashPaysOn(new Date(at).toISOString().slice(0, 10));
}

// ─────────────────────────────────────────────────────────────────────────────
// THE 150,000 G$ HOUSE BOSS BOUNTY (from 2026-11-29).
//
// A G$ pot split evenly across the first BOUNTY winners whose clean Hard run is
// approved on ops. Web only: G$ cannot appear or be paid inside MiniPay, so a
// MiniPay win stays points-only and MiniPay surfaces never mention it.
//
// Separate from the paused $5 prize above: its own record field (rewardGdollar),
// its own claim key and its own spend counter, so neither can drain the other
// and a player paid under the old terms can still win this one.
//
// The payout is this constant, never a stored value (C-02).
// ─────────────────────────────────────────────────────────────────────────────
export const HOUSE_BOSS_BOUNTY_STARTS_ON = "2026-11-29";
export const HOUSE_BOSS_BOUNTY_POOL_GDOLLAR = 150_000;
export const HOUSE_BOSS_BOUNTY_WINNERS = 10;
export const HOUSE_BOSS_BOUNTY_PER_WINNER_GDOLLAR = Math.floor(HOUSE_BOSS_BOUNTY_POOL_GDOLLAR / HOUSE_BOSS_BOUNTY_WINNERS);

/** Whether a win recorded on `day` (UTC) enters the G$ bounty. */
export function houseBossBountyLiveOn(day: string): boolean {
  return day >= HOUSE_BOSS_BOUNTY_STARTS_ON;
}

export function houseBossBountyLive(at: number = Date.now()): boolean {
  return houseBossBountyLiveOn(new Date(at).toISOString().slice(0, 10));
}

export function formatBountyGdollar(amount: number): string {
  return `${amount.toLocaleString("en-US")} G$`;
}
