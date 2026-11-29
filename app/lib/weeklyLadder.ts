import { redis } from "./redis";
import { isBountyExcluded } from "./bounty";

// ── Weekly ladder ────────────────────────────────────────────────────────────
// A points race over one UTC week, Monday 00:00 → Monday 00:00. Each week has
// its own keys, so the "reset" is just the week id changing: nothing has to run
// at midnight, and last week's board stays readable for the champion banner.
//
// Only real match results feed it (House matches and ranked PvP). Check-in,
// referral and boss-claim bonuses go to the all-time board only, so the ladder
// measures play that week rather than who claimed the most one-off bonuses.

const KEEP_WEEKS = 12;
const TTL_SECONDS = 60 * 60 * 24 * 7 * KEEP_WEEKS;

const pointsKey = (week: string) => `weekly:pts:${week}`;
const winsKey = (week: string) => `weekly:wins:${week}`;
const lossesKey = (week: string) => `weekly:losses:${week}`;
const namesKey = (week: string) => `weekly:names:${week}`;

/** The week id: the Monday (UTC) the week starts on, as YYYY-MM-DD. */
export function weekStartUTC(at: Date = new Date()): string {
  const d = new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate()));
  const daysSinceMonday = (d.getUTCDay() + 6) % 7;
  d.setUTCDate(d.getUTCDate() - daysSinceMonday);
  return d.toISOString().slice(0, 10);
}

export function previousWeekStartUTC(at: Date = new Date()): string {
  const monday = new Date(`${weekStartUTC(at)}T00:00:00Z`);
  monday.setUTCDate(monday.getUTCDate() - 7);
  return monday.toISOString().slice(0, 10);
}

/** Epoch ms at which the current week ends and the ladder resets. */
export function weeklyResetAt(at: Date = new Date()): number {
  const monday = new Date(`${weekStartUTC(at)}T00:00:00Z`);
  monday.setUTCDate(monday.getUTCDate() + 7);
  return monday.getTime();
}

export async function recordWeeklyMatch(params: {
  address: string;
  name?: string | null;
  won: boolean;
  points: number;
  at?: Date;
}): Promise<void> {
  const addr = params.address.toLowerCase();
  if (!addr || isBountyExcluded(addr)) return;
  const week = weekStartUTC(params.at);
  const points = Math.max(0, Math.round(params.points));

  await Promise.all([
    redis.zincrby(pointsKey(week), points, addr),
    redis.zincrby(params.won ? winsKey(week) : lossesKey(week), 1, addr),
    params.name?.trim()
      ? redis.hset(namesKey(week), { [addr]: params.name.trim().slice(0, 24) })
      : Promise.resolve(0),
  ]);
  await Promise.all(
    [pointsKey, winsKey, lossesKey, namesKey].map((k) => redis.expire(k(week), TTL_SECONDS)),
  );
}

export type WeeklyStanding = {
  rank: number;
  address: string;
  name: string | null;
  points: number;
  wins: number;
  losses: number;
};

export async function getWeeklyStandings(
  week: string = weekStartUTC(),
  limit = 50,
): Promise<WeeklyStanding[]> {
  const raw = await redis
    .zrange<string | number>(pointsKey(week), 0, Math.max(0, limit - 1), { rev: true, withScores: true })
    .catch(() => [] as (string | number)[]);

  // withScores comes back flat: [member, score, member, score, ...]
  const rows: { address: string; points: number }[] = [];
  for (let i = 0; i + 1 < raw.length; i += 2) {
    rows.push({ address: String(raw[i]), points: Number(raw[i + 1]) || 0 });
  }
  if (rows.length === 0) return [];

  const [wins, losses, names] = await Promise.all([
    Promise.all(rows.map((r) => redis.zscore(winsKey(week), r.address).catch(() => null))),
    Promise.all(rows.map((r) => redis.zscore(lossesKey(week), r.address).catch(() => null))),
    redis.hgetall<Record<string, string>>(namesKey(week)).catch(() => null),
  ]);

  return rows.map((r, i) => ({
    rank: i + 1,
    address: r.address,
    name: names?.[r.address] ?? null,
    points: r.points,
    wins: Number(wins[i]) || 0,
    losses: Number(losses[i]) || 0,
  }));
}
