import { redis } from "./redis";
import { LeaderboardTab } from "./matchmaking";

const CASUAL_KEY = "leaderboard:casual";
const RANKED_KEY = "leaderboard:ranked";

// ── Per-player match history ──────────────────────────────────────────────────

export type ServerMatchRecord = {
  id: string;
  date: string;               // ISO string
  playerCharId: string;
  opponentCharId: string;
  outcome: "win" | "loss";
  pointsEarned: number;
  playerRoundsWon: number;
  opponentRoundsWon: number;
};

export async function recordMatchHistory(address: string, record: ServerMatchRecord): Promise<void> {
  const key = `history:${address.toLowerCase()}`;
  const existing = (await redis.get<ServerMatchRecord[]>(key)) ?? [];
  // Prepend newest, cap at 50 records, 90-day TTL
  const updated = [record, ...existing.filter(r => r.id !== record.id)].slice(0, 50);
  await redis.set(key, updated, { ex: 60 * 60 * 24 * 90 });
  // A finished match may be the last thing a pending referral was waiting for.
  // Run after the response so a chain read never slows the result screen.
  try {
    const { after } = await import("next/server");
    after(() => import("./referralLedger").then((m) => m.settleIfPending(address)).catch(() => {}));
  } catch {
    // Outside a request (scripts, tests): the cron sweep settles it instead.
  }
}

export async function getMatchHistory(address: string): Promise<ServerMatchRecord[]> {
  const key = `history:${address.toLowerCase()}`;
  return (await redis.get<ServerMatchRecord[]>(key)) ?? [];
}

export type PlayerEntry = {
  address: string;
  name?: string;
  wins: number;
  losses: number;
  points: number;
  lastSeen: number;
};

export type LeaderboardData = {
  casual: Record<string, PlayerEntry>;
  ranked: Record<string, PlayerEntry>;
};

export async function readLeaderboard(): Promise<LeaderboardData> {
  const [casual, ranked] = await Promise.all([
    redis.get<Record<string, PlayerEntry>>(CASUAL_KEY),
    redis.get<Record<string, PlayerEntry>>(RANKED_KEY),
  ]);
  return { casual: casual ?? {}, ranked: ranked ?? {} };
}

export async function writeLeaderboard(data: LeaderboardData) {
  await Promise.all([
    redis.set(CASUAL_KEY, data.casual),
    redis.set(RANKED_KEY, data.ranked),
  ]);
}

export async function recordMatchResult(params: {
  playerAddress: string;
  playerName?: string;
  won: boolean;
  pointsEarned: number;
  leaderboard: LeaderboardTab;
  /** false for bonus points (referrals): adds points without a win or loss. */
  countsAsMatch?: boolean;
}) {
  const { playerAddress, playerName, won, pointsEarned, leaderboard, countsAsMatch = true } = params;
  const addr = playerAddress.toLowerCase();
  const data = await readLeaderboard();
  const now = Date.now();

  function upsert(map: Record<string, PlayerEntry>) {
    const existing = map[addr] ?? { address: addr, wins: 0, losses: 0, points: 0, lastSeen: now };
    if (countsAsMatch) {
      existing.wins += won ? 1 : 0;
      existing.losses += won ? 0 : 1;
    }
    existing.points += pointsEarned;
    existing.lastSeen = now;
    if (playerName?.trim()) existing.name = playerName.trim().slice(0, 24);
    map[addr] = existing;
  }

  if (leaderboard === "ranked") upsert(data.ranked);
  else upsert(data.casual);

  await writeLeaderboard(data);
}

// ── Server-authoritative progression (M-07) ──────────────────────────────────
// Only the real match-completion paths call recordPlayerMatchOutcome, so daily
// challenge stats and win-streak achievements are derived from server-computed
// outcomes and can no longer be forged by client-reported numbers.

export type PlayerDaily = { wins: number; played: number };
export type WinStreak = { current: number; max: number };

function progressDayUTC() {
  return new Date().toISOString().slice(0, 10);
}

export async function recordPlayerMatchOutcome(address: string, won: boolean): Promise<void> {
  const addr = address.toLowerCase();
  const dayKey = `player-daily:${addr}:${progressDayUTC()}`;
  const streakKey = `player-winstreak:${addr}`;

  const [daily, streak] = await Promise.all([
    redis.get<PlayerDaily>(dayKey),
    redis.get<WinStreak>(streakKey),
  ]);

  const nextDaily: PlayerDaily = {
    wins: (daily?.wins ?? 0) + (won ? 1 : 0),
    played: (daily?.played ?? 0) + 1,
  };
  const current = won ? (streak?.current ?? 0) + 1 : 0;
  const nextStreak: WinStreak = { current, max: Math.max(current, streak?.max ?? 0) };

  await Promise.all([
    redis.set(dayKey, nextDaily, { ex: 60 * 60 * 48 }), // keep two days
    redis.set(streakKey, nextStreak),
  ]);
}

export async function getPlayerDaily(address: string): Promise<PlayerDaily> {
  const key = `player-daily:${address.toLowerCase()}:${progressDayUTC()}`;
  return (await redis.get<PlayerDaily>(key)) ?? { wins: 0, played: 0 };
}

// Cumulative stats for achievements, derived from the server leaderboard and
// the server-recorded win streak — never from client input.
export async function getPlayerServerStats(address: string): Promise<{
  matchesWon: number; matchesLost: number; matchesPlayed: number; playerPoints: number; maxWinStreak: number;
}> {
  const addr = address.toLowerCase();
  const [board, streak] = await Promise.all([
    readLeaderboard(),
    redis.get<WinStreak>(`player-winstreak:${addr}`),
  ]);
  const c = board.casual[addr];
  const r = board.ranked[addr];
  const matchesWon = (c?.wins ?? 0) + (r?.wins ?? 0);
  const matchesLost = (c?.losses ?? 0) + (r?.losses ?? 0);
  return {
    matchesWon,
    matchesLost,
    matchesPlayed: matchesWon + matchesLost,
    playerPoints: (c?.points ?? 0) + (r?.points ?? 0),
    maxWinStreak: streak?.max ?? 0,
  };
}

// Bot players — seeded AI opponents to keep the board populated
export const BOT_PLAYERS: PlayerEntry[] = [
  { address: "0xB071d7A6F3EA0000000000000000000000000001", name: "ShadowFist", wins: 312, losses: 89, points: 850, lastSeen: Date.now() - 900_000 },
  { address: "0xB071d7A6F3EA0000000000000000000000000002", name: "CeloStriker", wins: 267, losses: 104, points: 780, lastSeen: Date.now() - 1_800_000 },
  { address: "0xB071d7A6F3EA0000000000000000000000000003", name: "AlphaOrder", wins: 231, losses: 121, points: 710, lastSeen: Date.now() - 3_600_000 },
  { address: "0xB071d7A6F3EA0000000000000000000000000004", name: "KnockKing", wins: 198, losses: 137, points: 650, lastSeen: Date.now() - 7_200_000 },
  { address: "0xB071d7A6F3EA0000000000000000000000000005", name: "ZenMaster", wins: 174, losses: 148, points: 590, lastSeen: Date.now() - 10_800_000 },
  { address: "0xB071d7A6F3EA0000000000000000000000000006", name: "GlitchHunter", wins: 153, losses: 162, points: 520, lastSeen: Date.now() - 14_400_000 },
  { address: "0xB071d7A6F3EA0000000000000000000000000007", name: "VoidWalker", wins: 134, losses: 179, points: 460, lastSeen: Date.now() - 21_600_000 },
  { address: "0xB071d7A6F3EA0000000000000000000000000008", name: "IronGuard", wins: 118, losses: 193, points: 390, lastSeen: Date.now() - 28_800_000 },
  { address: "0xB071d7A6F3EA0000000000000000000000000009", name: "SwiftBlade", wins: 97, losses: 208, points: 310, lastSeen: Date.now() - 43_200_000 },
  { address: "0xB071d7A6F3EA000000000000000000000000000A", name: "NeoFighter", wins: 81, losses: 224, points: 220, lastSeen: Date.now() - 86_400_000 },
];
