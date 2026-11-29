import { NextRequest, NextResponse } from "next/server";
import { readLeaderboard, PlayerEntry, BOT_PLAYERS } from "../../lib/leaderboard";
import { getWeeklyStandings, previousWeekStartUTC, weekStartUTC, weeklyResetAt } from "../../lib/weeklyLadder";

export async function POST(req: NextRequest) {
  void req;
  return NextResponse.json({ error: "Leaderboard writes are server-managed" }, { status: 405 });
}

// GET /api/leaderboard?tab=casual|ranked|weekly&limit=50
export async function GET(req: NextRequest) {
  const tabParam = req.nextUrl.searchParams.get("tab") ?? "casual";
  const limit = Math.min(parseInt(req.nextUrl.searchParams.get("limit") ?? "50", 10) || 50, 200);

  // The weekly ladder has no bots: it is meant to be empty on Monday morning,
  // which is the point — everyone starts level.
  if (tabParam === "weekly") {
    const week = weekStartUTC();
    const lastWeek = previousWeekStartUTC();
    const [players, lastWeekTop] = await Promise.all([
      getWeeklyStandings(week, limit),
      getWeeklyStandings(lastWeek, 3),
    ]);
    return NextResponse.json({
      tab: "weekly",
      week,
      resetsAt: weeklyResetAt(),
      players: players.map((p) => ({ ...p, name: p.name ?? undefined })),
      lastWeek: { week: lastWeek, top: lastWeekTop },
    });
  }

  const tab = tabParam === "ranked" ? "ranked" : "casual";

  const data = await readLeaderboard();
  const map: Record<string, PlayerEntry> = tab === "ranked" ? data.ranked : data.casual;

  // Merge real players with bots; real players override bots at the same address
  const merged: Record<string, PlayerEntry> = {};
  for (const bot of BOT_PLAYERS) merged[bot.address.toLowerCase()] = bot;
  for (const [addr, entry] of Object.entries(map)) merged[addr.toLowerCase()] = entry;

  const players = Object.values(merged)
    .sort((a, b) => b.points - a.points)
    .slice(0, limit)
    .map((p, i) => ({ ...p, rank: i + 1 }));

  return NextResponse.json({ players, tab });
}
