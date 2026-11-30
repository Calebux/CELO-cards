import { requireGameplaySession, controlsGameplay, gameplayDenied, bindingFor } from "../../../../lib/gameplayAuth";
import { admitGame } from "../../../../lib/gameAdmission";
import { withMatchLock } from "../../../../lib/matchLock";
import { NextRequest, NextResponse } from "next/server";
import { redis, isRedisConfigured } from "../../../../lib/redis";
import { CHARACTERS } from "../../../../lib/gameData";
import { clampDifficulty, gateDifficultyByPremium } from "../../../../lib/houseDifficulty";
import { readOwnedPremium } from "../../../../lib/premiumOwnership";
import { checkRateLimit, sanitizePlayerName } from "../../../../lib/rateLimit";
import { resolveAgentStatus } from "../../../../lib/goodagent-server";

export const dynamic = "force-dynamic";

const HOUSE_ABANDONED_MS = 10 * 60 * 1000;

export async function GET(req: NextRequest) {
  const address = req.nextUrl.searchParams.get("address") ?? "";
  if (!/^0x[a-fA-F0-9]{40}$/.test(address)) return NextResponse.json({ error: "Invalid address" }, { status: 400 });
  const identity = await requireGameplaySession(req, address);
  if (identity instanceof NextResponse) return identity;
  if (!isRedisConfigured) return NextResponse.json({ error: "Live matches are unavailable" }, { status: 503 });
  const state = await redis.get<HouseMatchState>(`match:vshouse:${address.toLowerCase()}`);
  // A match saved by another session of this address is not this browser's to
  // resume: report nothing rather than demanding an account confirmation.
  const visible = state && controlsGameplay(identity, { address, gameplayBinding: state.gameplayBinding }) ? state : null;
  return NextResponse.json({ state: visible }, { headers: { "Cache-Control": "no-store" } });
}

/**
 * The shape resolve stores under `match:vshouse:<addr>`. Kept in step with the
 * declaration there — this route only creates it; resolve owns advancing it.
 */
interface HouseMatchState {
  gameplayBinding?: string;
  completed?: boolean;
  matchId: string;
  playerRoundsWon: number;
  opponentRoundsWon: number;
  roundNumber: number;
  lastUpdated: number;
  attunementSurgeUsed: boolean;
  usedCardIds: string[];
  previousAiOrderIds: string[];
  difficulty: 0 | 1 | 2 | 3;
  playerCharacterId?: string;
  opponentCharacterId?: string;
}

/**
 * POST /api/match/vshouse/start — open a vs-house match and pin its difficulty.
 *
 * Pins the human player’s difficulty and roster before resolution.
 */
export async function POST(req: NextRequest) {
  if (req.headers.has("x-agent-key")) return NextResponse.json({ error: "Agent gameplay has been retired", code: "AGENTS_RETIRED" }, { status: 410 });
  let body: {
    matchId?: string;
    playerAddress?: string;
    playerName?: string;
    playerCharacterId?: string;
    opponentCharacterId?: string;
    difficulty?: number;
    wagered?: boolean;
  };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  if (!body || typeof body !== "object") return NextResponse.json({ error: "Invalid body" }, { status: 400 });
  const matchId = typeof body.matchId === "string" ? body.matchId.trim() : "";
  const playerAddress = typeof body.playerAddress === "string" ? body.playerAddress.trim() : "";
  if (!matchId || matchId.length > 160 || !/^0x[a-fA-F0-9]{40}$/.test(playerAddress)) {
    return NextResponse.json({ error: "matchId and playerAddress required" }, { status: 400 });
  }

  const identity = await requireGameplaySession(req, playerAddress);
  if (identity instanceof NextResponse) return identity;
  if (!isRedisConfigured) return NextResponse.json({ error: "Live matches are unavailable" }, { status: 503 });
  const addr = playerAddress.toLowerCase();
  if (await resolveAgentStatus(addr)) return NextResponse.json({ error: "Agent gameplay has been retired", code: "AGENTS_RETIRED" }, { status: 410 });
  if (!(await checkRateLimit(`vshouse-start:${addr}`, 30, 60))) {
    return NextResponse.json({ error: "RATE_LIMITED" }, { status: 429 });
  }

  const playerChar = CHARACTERS.find((c) => c.id === body.playerCharacterId);
  const opponentChar = CHARACTERS.find((c) => c.id === body.opponentCharacterId);
  if (!playerChar || !opponentChar) {
    return NextResponse.json({ error: "Unknown character" }, { status: 400 });
  }

  return withMatchLock<NextResponse>(`house:${addr}`, async () => {
    const existing = await redis.get<HouseMatchState>(`match:vshouse:${addr}`);
    // Only a live run from another session blocks a new one. A finished or
    // abandoned run (idle past HOUSE_ABANDONED_MS) is simply replaced.
    const live = existing && !existing.completed && Date.now() - (existing.lastUpdated ?? 0) < HOUSE_ABANDONED_MS;
    if (existing && (live || existing.matchId === matchId) && !controlsGameplay(identity, { address: addr, gameplayBinding: existing.gameplayBinding })) return gameplayDenied();
    if (existing?.matchId === matchId) return NextResponse.json({ ok: true, ...existing });
    // Premium ownership caps the scoring tier for every player.
    const requested = clampDifficulty(body.difficulty ?? 0);
    const ownedPremiumCount = (await readOwnedPremium(addr)).length;
    // Caps what the match PAYS, never how hard the opponent fights — the upper
    // chamber finale still escalates to the boss for everyone.
    const difficulty = gateDifficultyByPremium(requested, ownedPremiumCount);
    const allowed = await admitGame(addr, matchId, "house");
    if (!allowed) return NextResponse.json({ error: "Your free matches are used up — a season pass unlocks unlimited play.", reason: "needs-pass" }, { status: 402 });
    const state: HouseMatchState = {
      gameplayBinding: bindingFor(identity),
      matchId,
      playerRoundsWon: 0,
      opponentRoundsWon: 0,
      roundNumber: 1,
      lastUpdated: Date.now(),
      attunementSurgeUsed: false,
      usedCardIds: [],
      previousAiOrderIds: [],
      difficulty,
      // Keep roster stable across rounds.
      playerCharacterId: playerChar.id,
      opponentCharacterId: opponentChar.id,
    };
    await redis.set(`match:vshouse:${addr}`, state, { ex: 3600 });

    return NextResponse.json({
      ok: true,
      matchId,
      difficulty,
      // Set when the requested tier was above what this wallet has unlocked. The
      // match still opens — at the tier they can play — rather than failing.
      difficultyGated: difficulty < requested ? { requested, granted: difficulty } : null,
      playerCharacterId: playerChar.id,
      opponentCharacterId: opponentChar.id,
      playerName: sanitizePlayerName(body.playerName ?? "") ?? null,
    });
  }, () => NextResponse.json({ error: "Match is busy — please retry" }, { status: 409 }));
}
