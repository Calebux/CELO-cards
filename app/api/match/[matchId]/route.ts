import { requireGameplaySession, gameplayIdentity, controlsGameplay, gameplayDenied } from "../../../lib/gameplayAuth";
import { admitGame } from "../../../lib/gameAdmission";
import { getCardProgress } from "../../../lib/cardProgressServer";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

import { NextRequest, NextResponse } from "next/server";
import { resolveRound, SlotResult, calcEnergyPool } from "../../../lib/combatEngine";
import { CARDS, CHARACTERS } from "../../../lib/gameData";
import {
  getActiveMatchIdForAddress,
  getMatch,
  setMatch,
  deleteMatch,
  addToOpenMatches,
  removeFromOpenMatches,
  removeOpenMatchSummary,
  setActiveMatchForAddress,
  clearActiveMatchForAddress,
  setOpenMatchSummary,
} from "../../../lib/redis";
import { redis } from "../../../lib/redis";
import { recordMatchResult, recordMatchHistory, recordPlayerMatchOutcome } from "../../../lib/leaderboard";
import { recordWeeklyMatch } from "../../../lib/weeklyLadder";
import { recordBountyPoints } from "../../../lib/bounty";
import { withMatchLock } from "../../../lib/matchLock";
import { MultiplayerMode, isRankedMultiplayerMode } from "../../../lib/matchmaking";
import { recordRankedMatchTelemetry, recordRankedRoundTelemetry } from "../../../lib/rankedTelemetry";
import { ServerMatch, newServerMatch, closeJoinWindow, isJoinWindowOpen, reopenJoinWindow, WagerCurrency } from "../../../lib/serverMatch";
import { sendTelegramNewMatchAlert } from "../../../lib/telegram";
import { attributeStakeOnChain } from "../../../lib/arenaV2Server";
import { ARENA_V2_ACTIVE } from "../../../lib/arenaV2";
import { WAGERS_ENABLED } from "../../../lib/wagerConfig";
import { MatchAction, MatchActionAuth, verifyMatchActionSignature, MATCH_AUTH_REQUIRED, MATCH_ACTION_AUTH_TTL_MS, slotBindingViolation } from "../../../lib/matchAuth";
import { verifyOrderReveal } from "../../../lib/commitReveal";
import { claimCardProgressRound, recordResolvedCardPerformance } from "../../../lib/cardProgressServer";
import { sanitizePlayerName } from "../../../lib/rateLimit";
import type { OpenMatchSummary } from "../../../lib/redis";

const ROUND_GRACE_MS = 30 * 1000; // grace when one player has submitted and the other is reconnecting

function validRole(role: unknown): role is "host" | "joiner" {
  return role === "host" || role === "joiner";
}

function validMode(mode: unknown): mode is MultiplayerMode {
  return mode === "wager" || mode === "ranked" || mode === "tournament";
}

function modeNeedsEntryTx(mode: MultiplayerMode): boolean {
  return mode === "wager" || mode === "ranked";
}

function buildOpenMatchSummary(matchId: string, match: ServerMatch): OpenMatchSummary {
  return {
    id: matchId,
    hostName: match.host.playerName ?? null,
    hostAddress: match.host.address ?? null,
    createdAt: match.createdAt,
    mode: match.mode,
    hostCharSelected: !!match.host.charId,
  };
}

function validWagerCurrency(currency: unknown): currency is WagerCurrency {
  return currency === "cusd" || currency === "celo" || currency === "gdollar" || currency === "usdt" || currency === "usdc";
}

// Only escrow-backed wagers are allowed: the three stablecoins that stake into
// the verified KnockOrderArenaV2 contract, whose payout binds to real on-chain
// participants and amounts. G$ and native CELO settle straight from the
// treasury with no escrow, so their winner/pot can't be trusted — reject them
// at creation so no unescrowed wager can exist.
const ESCROW_WAGER_CURRENCIES = new Set<WagerCurrency>(["usdt", "usdc", "cusd"]);
function isEscrowWagerCurrency(currency: unknown): currency is WagerCurrency {
  return ARENA_V2_ACTIVE && validWagerCurrency(currency) && ESCROW_WAGER_CURRENCIES.has(currency);
}

function authAddress(auth: unknown): string | null {
  if (!auth || typeof auth !== "object") return null;
  const address = (auth as MatchActionAuth).address;
  return typeof address === "string" && /^0x[0-9a-fA-F]{40}$/.test(address) ? address.toLowerCase() : null;
}

async function requireWagerActionAuth(params: {
  matchId: string;
  role: "host" | "joiner";
  action: MatchAction;
  round?: number;
  payload: Record<string, unknown>;
  auth: unknown;
  expectedAddress?: string | null;
}): Promise<NextResponse | null> {
  const authBody = params.auth && typeof params.auth === "object" ? params.auth as MatchActionAuth : null;
  const wallet = authAddress(authBody);
  const signature = authBody?.signature;
  const issuedAt = Number(authBody?.issuedAt);
  if (!wallet || !signature || !Number.isFinite(issuedAt)) {
    return NextResponse.json({ error: "Signed match action required" }, { status: 401 });
  }
  if (params.expectedAddress && wallet !== params.expectedAddress.toLowerCase()) {
    return NextResponse.json({ error: "Signed wallet does not match player slot" }, { status: 403 });
  }
  const ok = await verifyMatchActionSignature({
    wallet,
    matchId: params.matchId,
    role: params.role,
    action: params.action,
    round: params.round,
    payload: params.payload,
    issuedAt,
    signature,
  });
  if (!ok) return NextResponse.json({ error: "Invalid match action signature" }, { status: 401 });

  // Replay protection (C-01): a signed action is single-use within its TTL, so a
  // captured signature cannot be re-submitted. Storage failures reject it.
  const nonceKey = `match-nonce:${params.matchId}:${params.role}:${params.action}:${params.round ?? 0}:${issuedAt}`;
  const fresh = await redis
    .set(nonceKey, "1", { nx: true, ex: Math.ceil(MATCH_ACTION_AUTH_TTL_MS / 1000) })
    .catch(() => null);
  if (!fresh) return NextResponse.json({ error: "Replayed match action" }, { status: 409 });

  return null;
}

// ── Commit-reveal (C-01/H-08) ───────────────────────────────────────────────
// Active only for wager matches once MATCH_AUTH_REQUIRED is on. When active, a
// round order is never submitted in plaintext: each side commits keccak(order‖
// salt), and only after BOTH have committed does either reveal (order+salt).
// This makes an order impossible to read or overwrite after the fact, and binds
// the resolved outcome to orders locked in before either side saw the other's.
// Default off → casual/ranked play is completely unchanged.
function commitRevealActive(mode: string | undefined): boolean {
  return mode === "wager" && MATCH_AUTH_REQUIRED;
}

// A new round clears BOTH slots' order + commit state exactly once. Shared by the
// commit and submit/reveal paths so a round advances identically through either.
function advanceRoundIfNeeded(match: ServerMatch, round: number): void {
  if (round <= match.round) return;
  if (match.resolvedSlots) match.previousRounds = [...(match.previousRounds ?? []), {
    round: match.round, slots: match.resolvedSlots, hostWins: match.hostWins, joinerWins: match.joinerWins,
  }].slice(-10);
  match.round = round;
  for (const slot of [match.host, match.joiner]) {
    slot.cardIds = null;
    slot.orderRound = 0;
    slot.commitHash = null;
    slot.commitRound = 0;
  }
  match.resolvedSlots = null;
  match.roundSubmitStartedAt = null;
}

// ── Perspective flip for joiner ─────────────────────────────────────────────

function flipPerspective(slots: SlotResult[]): SlotResult[] {
  return slots.map((s) => ({
    ...s,
    playerCard: s.opponentCard,
    opponentCard: s.playerCard,
    playerKnock: s.opponentKnock,
    opponentKnock: s.playerKnock,
    winner:
      s.winner === "player" ? "opponent" :
      s.winner === "opponent" ? "player" : "draw",
    typeAdvantage:
      s.typeAdvantage === "win" ? "lose" :
      s.typeAdvantage === "lose" ? "win" : "draw",
    priorityWinner:
      s.priorityWinner === "player" ? "opponent" :
      s.priorityWinner === "opponent" ? "player" : "tie",
    playerAttunementBoosted: s.opponentAttunementBoosted,
    opponentAttunementBoosted: s.playerAttunementBoosted,
    playerEffectivePriority: s.opponentEffectivePriority,
    opponentEffectivePriority: s.playerEffectivePriority,
    playerUltimate: s.opponentUltimate,
    opponentUltimate: s.playerUltimate,
  }));
}

// ── Route helpers ──────────────────────────────────────────────────────────

type Ctx = { params: Promise<{ matchId: string }> };

async function closePreviousHostRoom(address: string, currentMatchId: string): Promise<void> {
  const previousMatchId = await getActiveMatchIdForAddress(address).catch(() => null);
  if (!previousMatchId || previousMatchId === currentMatchId) return;

  const previousMatch = await getMatch<ServerMatch>(previousMatchId).catch(() => null);
  if (
    !previousMatch ||
    previousMatch.host.address?.toLowerCase() !== address.toLowerCase() ||
    previousMatch.joiner.charId ||
    previousMatch.completedAt ||
    previousMatch.abortedBy
  ) {
    return;
  }

  closeJoinWindow(previousMatch);
  await setMatch(previousMatchId, previousMatch).catch(() => {});
  await Promise.allSettled([
    removeFromOpenMatches(previousMatchId),
    removeOpenMatchSummary(previousMatchId),
  ]);
}

// GET — poll match state
export async function GET(req: NextRequest, ctx: Ctx) {
  const { matchId } = await ctx.params;
  if (!/^[a-zA-Z0-9_-]{1,160}$/.test(matchId)) return NextResponse.json({ error: "Invalid match ID" }, { status: 400 });
  const role = req.nextUrl.searchParams.get("role") as "host" | "joiner" | null;

  let match = await getMatch<ServerMatch>(matchId);

  if (!match) {
    return NextResponse.json({ error: "Match not found" }, { status: 404 });
  }

  const joinInviteExpired =
    role === "joiner" &&
    !match.joiner.charId &&
    !isJoinWindowOpen(match);
  if (joinInviteExpired) {
    await Promise.allSettled([
      removeFromOpenMatches(matchId),
      removeOpenMatchSummary(matchId),
    ]);
    return NextResponse.json({ error: "Match invite is inactive. Ask the host to resume it first." }, { status: 410 });
  }

  const self = role === "host" ? match.host : match.joiner;
  const other = role === "host" ? match.joiner : match.host;
  const opponentCharId = other.charId;

  let phase: "waiting-for-opponent" | "resolved" | "lobby";
  if (match.resolvedSlots !== null) {
    phase = "resolved";
  } else if (!opponentCharId) {
    phase = "lobby";
  } else {
    phase = "waiting-for-opponent";
  }

  const requestedRound = Number(req.nextUrl.searchParams.get("round"));
  const archived = match.previousRounds?.find(item => item.round === requestedRound);
  const rawSlots = archived?.slots ?? match.resolvedSlots;
  if (archived) phase = "resolved";
  const slots = rawSlots
    ? role === "joiner" ? flipPerspective(rawSlots) : rawSlots
    : null;
  const oneSubmittedThisRound =
    (match.host.orderRound === match.round && !!match.host.cardIds) !==
    (match.joiner.orderRound === match.round && !!match.joiner.cardIds);
  const submitStartedAt = match.roundSubmitStartedAt ?? null;
  const graceRemainingMs = oneSubmittedThisRound && submitStartedAt
    ? Math.max(0, ROUND_GRACE_MS - (Date.now() - submitStartedAt))
    : 0;
  const opponentReconnecting = oneSubmittedThisRound && graceRemainingMs > 0;

  // Commit-reveal state (C-01/H-08) — lets the web client drive the two-step
  // commit→reveal flow. All false/absent for casual/ranked (commit-reveal off).
  const usesCommitReveal = commitRevealActive(match.mode);
  const committedFor = (s: typeof self) => !!s.commitHash && s.commitRound === match.round;
  const revealedFor = (s: typeof self) => s.orderRound === match.round && !!s.cardIds;

  return NextResponse.json({
    round: archived?.round ?? match.round,
    commitReveal: usesCommitReveal,
    selfCommitted: usesCommitReveal ? committedFor(self) : undefined,
    opponentCommitted: usesCommitReveal ? committedFor(other) : undefined,
    bothCommitted: usesCommitReveal ? committedFor(self) && committedFor(other) : undefined,
    selfRevealed: usesCommitReveal ? revealedFor(self) : undefined,
    opponentRevealed: usesCommitReveal ? revealedFor(other) : undefined,
    opponentCharId,
    opponentName: other.playerName,
    selfCharId: self.charId,
    selfCardIds: controlsGameplay(await gameplayIdentity(req, self.address).catch(() => null), self) && self.orderRound === match.round ? self.cardIds : null,
    phase,
    slots,
    hostWins:        role === "host" ? (archived?.hostWins ?? match.hostWins) : (archived?.joinerWins ?? match.joinerWins),
    opponentWins:    role === "host" ? (archived?.joinerWins ?? match.joinerWins) : (archived?.hostWins ?? match.hostWins),
    selfWagered:     role === "host" ? !!match.hostWagerTx   : !!match.joinerWagerTx,
    opponentWagered: role === "host" ? !!match.joinerWagerTx : !!match.hostWagerTx,
    selfWagerCurrency: role === "host" ? match.hostWagerCurrency : match.joinerWagerCurrency,
    opponentWagerCurrency: role === "host" ? match.joinerWagerCurrency : match.hostWagerCurrency,
    requiredWagerCurrency: role === "joiner" ? match.hostWagerCurrency : match.joinerWagerCurrency,
    requiredWagerAmount: role === "joiner" ? match.hostWagerAmount : match.joinerWagerAmount,
    hostWagerAmount: match.hostWagerAmount,
    abortedBy:       match.abortedBy ?? null,
    mode:            match.mode,
    privateRoom: !!match.privateRoom,
    completed: archived ? archived.hostWins >= 3 || archived.joinerWins >= 3 : !!match.completedAt,
    paymentRequired: modeNeedsEntryTx(match.mode),
    opponentReconnecting,
    graceRemainingMs,
  });
}

// POST — register character
export async function POST(req: NextRequest, ctx: Ctx) {
  const { matchId } = await ctx.params;
  if (!/^[a-zA-Z0-9_-]{1,160}$/.test(matchId)) return NextResponse.json({ error: "Invalid match ID" }, { status: 400 });
  return withMatchLock(matchId, () => postImpl(req, ctx),
    () => NextResponse.json({ error: "Match is busy — please retry" }, { status: 409 }));
}

async function postImpl(req: NextRequest, ctx: Ctx) {
  const { matchId } = await ctx.params;
  if (!/^[a-zA-Z0-9_-]{1,160}$/.test(matchId)) return NextResponse.json({ error: "Invalid match ID" }, { status: 400 });

  let body: unknown;
  try { body = await req.json(); }
  catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }

  if (!body || typeof body !== "object") return NextResponse.json({ error: "Invalid body" }, { status: 400 });
  const { role, characterId, playerName, address, wagerTx, wagerAmount, wagerCurrency, matchAuth } = body as { role: unknown; characterId: unknown; playerName?: string; address?: string; wagerTx?: string; wagerAmount?: string; wagerCurrency?: WagerCurrency; matchAuth?: MatchActionAuth };

  if (!validRole(role)) {
    return NextResponse.json({ error: "role must be 'host' or 'joiner'" }, { status: 400 });
  }
  if (typeof characterId !== "string" || !CHARACTERS.find((c) => c.id === characterId)) {
    return NextResponse.json({ error: "Invalid characterId" }, { status: 400 });
  }

  const identity = await requireGameplaySession(req, address);
  if (identity instanceof NextResponse) return identity;
  const authenticated = identity.address;
  if (!address) return NextResponse.json({ error: "Address required" }, { status: 400 });
  const existingMatch = await getMatch<ServerMatch>(matchId);
  if (!controlsGameplay(identity, existingMatch?.[role])) return gameplayDenied();
  if (existingMatch?.completedAt || existingMatch?.abortedBy) return NextResponse.json({ error: "Match has ended" }, { status: 409 });
  if (!existingMatch && role !== "host") return NextResponse.json({ error: "Match not found" }, { status: 404 });
  const bound = existingMatch?.[role].address;
  if (bound && bound.toLowerCase() !== authenticated) return NextResponse.json({ error: "This slot belongs to another wallet" }, { status: 403 });
  const other = existingMatch?.[role === "host" ? "joiner" : "host"].address;
  if (other?.toLowerCase() === authenticated) return NextResponse.json({ error: "Choose a different opponent" }, { status: 409 });
  if (existingMatch?.[role].charId && existingMatch[role].charId !== characterId) return NextResponse.json({ error: "Character already selected" }, { status: 409 });
  if (existingMatch?.mode === "wager" && !WAGERS_ENABLED) {
    return NextResponse.json({ error: "Wagers are currently unavailable." }, { status: 403 });
  }
  if (existingMatch?.mode === "wager" || wagerTx || wagerAmount || wagerCurrency) {
    if (!address) return NextResponse.json({ error: "Address required for signed wager match action" }, { status: 400 });
    const authError = await requireWagerActionAuth({
      matchId,
      role,
      action: "character",
      payload: { characterId, playerName, address: address.toLowerCase(), wagerTx, wagerAmount, wagerCurrency },
      auth: matchAuth,
      expectedAddress: address,
    });
    if (authError) return authError;
  }

  // Immutable role binding (C-01): once a slot's wallet is set, it can't be
  // reassigned to a different wallet — blocks role/winner hijack in paid matches.
  const boundSlotAddress = role === "host" ? existingMatch?.host?.address : existingMatch?.joiner?.address;
  if (slotBindingViolation({
    mode: existingMatch?.mode,
    boundAddress: boundSlotAddress,
    incomingAddress: address,
    authRequired: MATCH_AUTH_REQUIRED,
  })) {
    return NextResponse.json({ error: "This player slot is already bound to another wallet" }, { status: 403 });
  }

  if (
    role === "joiner" &&
    existingMatch &&
    !existingMatch.joiner.charId &&
    !isJoinWindowOpen(existingMatch)
  ) {
    await Promise.allSettled([
      removeFromOpenMatches(matchId),
      removeOpenMatchSummary(matchId),
    ]);
    return NextResponse.json({ error: "Match invite is inactive. Ask the host to resume it first." }, { status: 410 });
  }

  if (!existingMatch && !(await redis.set(`match-created:${matchId}`, "1", { nx: true }))) {
    return NextResponse.json({ error: "This match ID has already been used. Create a new match." }, { status: 409 });
  }
  let match: ServerMatch | null = null;
  for (let attempt = 0; attempt < 5; attempt++) {
    match = attempt === 0 ? existingMatch ?? newServerMatch(matchId) : await getMatch<ServerMatch>(matchId) ?? newServerMatch(matchId);
    if (!controlsGameplay(identity, match[role])) return gameplayDenied();
    if (!match[role].address) match[role].gameplayBinding = identity.binding ?? undefined;
    match.lastActivity = Date.now();
    if (role === "host") {
      reopenJoinWindow(match);
      match.host.charId = characterId;
      const sName = sanitizePlayerName(playerName);
      if (sName) match.host.playerName = sName;
      if (address) match.host.address = address;
      if (match.mode === "wager" && WAGERS_ENABLED) {
        // Only escrow-backed stablecoins may be recorded as a wager currency.
        if (wagerCurrency !== undefined && !isEscrowWagerCurrency(wagerCurrency)) {
          return NextResponse.json({ error: "Wagers are only available in escrow-backed stablecoins (USDT, USDC, USDm)." }, { status: 400 });
        }
        if (typeof wagerTx === "string" && !match.hostWagerTx) match.hostWagerTx = wagerTx;
        if (typeof wagerAmount === "string" && !match.hostWagerAmount) match.hostWagerAmount = wagerAmount;
        if (isEscrowWagerCurrency(wagerCurrency) && !match.hostWagerCurrency) match.hostWagerCurrency = wagerCurrency;
      }
    } else {
      closeJoinWindow(match);
      match.joiner.charId = characterId;
      const sNameJ = sanitizePlayerName(playerName);
      if (sNameJ) match.joiner.playerName = sNameJ;
      if (address) match.joiner.address = address;
    }

    try {
      await setMatch(matchId, match);
      break;
    } catch {
      await new Promise(r => setTimeout(r, 50 + Math.random() * 100));
    }
  }

  // Track open/closed state in the lobby list
  if (role === "host") {
    if (match && !match.privateRoom) {
      await Promise.allSettled([
        addToOpenMatches(matchId),
        setOpenMatchSummary(buildOpenMatchSummary(matchId, match)),
      ]);
    }
    // Backup alert path: if keepalive was skipped, notify on first host character registration.
    const notifyKey = `notify:new-match:${matchId}`;
    const shouldNotify = await redis
      .set(notifyKey, "1", { nx: true, ex: 7200 })
      .then((v) => !!v)
      .catch(() => true);
    if (shouldNotify && match && !match.privateRoom) {
      await sendTelegramNewMatchAlert({
        matchId,
        mode: match.mode,
        hostName: match.host.playerName,
        hostAddress: match.host.address,
      }).catch(() => false);
    }
  } else if (role === "joiner") {
    await Promise.allSettled([
      removeFromOpenMatches(matchId),
      removeOpenMatchSummary(matchId),
    ]);
  }

  const activeAddress = role === "host" ? match?.host.address : match?.joiner.address;
  if (activeAddress) {
    if (role === "host") {
      await closePreviousHostRoom(activeAddress, matchId).catch(() => {});
    }
    await setActiveMatchForAddress(activeAddress, matchId).catch(() => {});
  }

  return NextResponse.json({ ok: true });
}

// PATCH — wager registration OR card order submission
export async function PATCH(req: NextRequest, ctx: Ctx) {
  const { matchId } = await ctx.params;
  if (!/^[a-zA-Z0-9_-]{1,160}$/.test(matchId)) return NextResponse.json({ error: "Invalid match ID" }, { status: 400 });
  return withMatchLock(matchId, () => patchImpl(req, ctx),
    () => NextResponse.json({ error: "Match is busy — please retry" }, { status: 409 }));
}

async function patchImpl(req: NextRequest, ctx: Ctx) {
  const { matchId } = await ctx.params;
  if (!/^[a-zA-Z0-9_-]{1,160}$/.test(matchId)) return NextResponse.json({ error: "Invalid match ID" }, { status: 400 });

  let body: unknown;
  try { body = await req.json(); }
  catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }

  if (!body || typeof body !== "object") return NextResponse.json({ error: "Invalid body" }, { status: 400 });
  const { role, cardIds, round, action, wagerTx, wagerAmount, wagerCurrency, playerName: patchPlayerName, address: patchAddress, mode: requestedMode, attunedCardIds, matchAuth, commit, salt, privateRoom } = body as {
    role: unknown;
    cardIds: unknown;
    round: unknown;
    action?: string;
    wagerTx?: string;
    wagerAmount?: string;
    wagerCurrency?: WagerCurrency;
    playerName?: string;
    address?: string;
    mode?: MultiplayerMode;
    attunedCardIds?: string[];
    matchAuth?: MatchActionAuth;
    commit?: string;
    salt?: string;
    privateRoom?: boolean;
  };

  if (!validRole(role)) {
    return NextResponse.json({ error: "role must be 'host' or 'joiner'" }, { status: 400 });
  }

  const identity = await requireGameplaySession(req, patchAddress);
  if (identity instanceof NextResponse) return identity;
  const authenticated = identity.address;
  const authMatch = await getMatch<ServerMatch>(matchId);
  if (!controlsGameplay(identity, authMatch?.[role])) return gameplayDenied();
  if (!authMatch && (action !== "keepalive" || role !== "host")) return NextResponse.json({ error: "Match not found" }, { status: 404 });
  if (authMatch?.completedAt || authMatch?.abortedBy) return NextResponse.json({ error: "Match has ended" }, { status: 409 });
  const bound = authMatch?.[role].address;
  if (bound && bound.toLowerCase() !== authenticated) return NextResponse.json({ error: "This slot belongs to another wallet" }, { status: 403 });
  if (!bound && action !== "keepalive") return NextResponse.json({ error: "Select a character first" }, { status: 409 });
  if (!bound && authMatch?.[role === "host" ? "joiner" : "host"].address?.toLowerCase() === authenticated) return NextResponse.json({ error: "Choose a different opponent" }, { status: 409 });
  if (authMatch && requestedMode && requestedMode !== authMatch.mode) return NextResponse.json({ error: "Match mode cannot change" }, { status: 409 });
  if (authMatch?.mode === "ranked" && action !== "keepalive" && action !== "quit") {
    if (!(await admitGame(authenticated, matchId, "ranked"))) return NextResponse.json({ error: "Free games exhausted" }, { status: 402 });
  }

  // ── Keepalive (host waiting on ready page) ──────────────────────────────
  // Server-side wager kill-switch (default off): a real boundary that direct
  // API calls can't bypass, unlike the UI gate. No new wager match can be
  // created or kept alive while wagers are disabled.
  if (requestedMode === "wager" && !WAGERS_ENABLED) {
    return NextResponse.json({ error: "Wagers are currently unavailable." }, { status: 403 });
  }

  if (action === "keepalive") {
    let match = await getMatch<ServerMatch>(matchId);
    if ((match?.mode === "wager" || requestedMode === "wager") && WAGERS_ENABLED) {
      const expectedAddress = typeof patchAddress === "string" ? patchAddress : match?.[role].address;
      const authError = await requireWagerActionAuth({
        matchId,
        role,
        action: "keepalive",
        payload: { playerName: patchPlayerName, address: expectedAddress?.toLowerCase(), mode: requestedMode },
        auth: matchAuth,
        expectedAddress,
      });
      if (authError) return authError;
    }
    if (!match) {
      // Match doesn't exist yet — create it now so it appears in open matches.
      // Default a modeless keepalive to ranked (not wager) so a missing mode
      // can never silently spin up a wager match.
      if (!(await redis.set(`match-created:${matchId}`, "1", { nx: true }))) {
        return NextResponse.json({ error: "This match ID has already been used. Create a new match." }, { status: 409 });
      }
      match = newServerMatch(matchId, validMode(requestedMode) ? requestedMode : "ranked");
      match.privateRoom = privateRoom === true;
    }
    match.lastActivity = Date.now();
    // Store player name and address if either side reconnects before character selection.
    const playerSlot = role === "host" ? match.host : match.joiner;
    if (!playerSlot.address) playerSlot.gameplayBinding = identity.binding ?? undefined;
    const sanitizedPatchName = sanitizePlayerName(patchPlayerName);
    if (sanitizedPatchName && !playerSlot.playerName) {
      playerSlot.playerName = sanitizedPatchName;
    }
    if (typeof patchAddress === "string" && patchAddress && !playerSlot.address) {
      playerSlot.address = authenticated;
    }
    if (!playerSlot.address) playerSlot.address = authenticated;
    if (role === "host" && !match.joiner.charId && !match.completedAt && !match.abortedBy) {
      reopenJoinWindow(match);
    }
    await setMatch(matchId, match).catch(() => {});
    const activeAddress = role === "host" ? match.host.address : match.joiner.address;
    if (activeAddress) {
      if (role === "host") {
        // A silent session must not close rooms created by another browser.
        if (identity.binding === null) await closePreviousHostRoom(activeAddress, matchId).catch(() => {});
      }
      await setActiveMatchForAddress(activeAddress, matchId).catch(() => {});
    }
    if (role === "host" && !match.privateRoom) {
      // Robust one-time alert per match id, even if the match was created before keepalive.
      const notifyKey = `notify:new-match:${matchId}`;
      const shouldNotify = await redis
        .set(notifyKey, "1", { nx: true, ex: 7200 })
        .then((v) => !!v)
        // Fail open: if Redis lock is unavailable, still send alert.
        .catch(() => true);
      if (shouldNotify) {
        await sendTelegramNewMatchAlert({
          matchId,
          mode: match.mode,
          hostName: match.host.playerName,
          hostAddress: match.host.address,
        }).catch(() => false);
      }
    }
    // Keep the match visible in open matches while waiting for a joiner
    if (validRole(role) && role === "host" && !match.joiner.charId && !match.privateRoom) {
      await Promise.allSettled([
        addToOpenMatches(matchId),
        setOpenMatchSummary(buildOpenMatchSummary(matchId, match)),
      ]);
    }
    return NextResponse.json({ ok: true });
  }

  // ── Register wager TX ───────────────────────────────────────────────────
  if (action === "wager") {
    if (!WAGERS_ENABLED) {
      return NextResponse.json({ error: "Wagers are currently unavailable." }, { status: 403 });
    }
    if (!isEscrowWagerCurrency(wagerCurrency)) {
      return NextResponse.json({ error: "Wagers are only available in escrow-backed stablecoins (USDT, USDC, USDm)." }, { status: 400 });
    }
    if (!patchAddress) return NextResponse.json({ error: "Address required for signed wager registration" }, { status: 400 });
    const authError = await requireWagerActionAuth({
      matchId,
      role,
      action: "wager",
      payload: { address: patchAddress.toLowerCase(), wagerTx, wagerAmount, wagerCurrency },
      auth: matchAuth,
      expectedAddress: patchAddress,
    });
    if (authError) return authError;
    for (let attempt = 0; attempt < 5; attempt++) {
      const match = await getMatch<ServerMatch>(matchId);
      if (!match) return NextResponse.json({ error: "Match not found" }, { status: 404 });
      if (match.mode !== "wager") {
        return NextResponse.json({ error: "Wager registration is only valid for wager matches" }, { status: 409 });
      }
      match.lastActivity = Date.now();
      const opponentCurrency = role === "host" ? match.joinerWagerCurrency : match.hostWagerCurrency;
      const opponentAmount = role === "host" ? match.joinerWagerAmount : match.hostWagerAmount;

      if (opponentCurrency && opponentCurrency !== wagerCurrency) {
        return NextResponse.json({ error: "Wager matches require both players to stake the same currency." }, { status: 409 });
      }
      if (typeof wagerAmount === "string" && opponentAmount && opponentAmount !== wagerAmount) {
        return NextResponse.json({ error: "Wager matches require both players to stake the same amount." }, { status: 409 });
      }

      if (role === "host") {
        match.hostWagerTx = wagerTx ?? null;
        match.hostWagerAmount = wagerAmount ?? null;
        match.hostWagerCurrency = wagerCurrency;
      } else {
        match.joinerWagerTx = wagerTx ?? null;
        match.joinerWagerAmount = wagerAmount ?? null;
        match.joinerWagerCurrency = wagerCurrency;
      }
      try {
        await setMatch(matchId, match);
        break;
      } catch {
        await new Promise(r => setTimeout(r, 50 + Math.random() * 100));
      }
    }

    // Attribute the stake on the verified ArenaV2 escrow contract, waiting for
    // the receipt. There is no treasury fallback: if attribution hasn't landed
    // by payout time, the payout route retries it from the recorded tx and
    // refuses to settle without an Active escrow match.
    let escrowAttributed = false;
    if (wagerTx && patchAddress && typeof wagerAmount === "string") {
      escrowAttributed = await attributeStakeOnChain({
        matchId,
        player: patchAddress,
        currency: wagerCurrency,
        amount: wagerAmount,
        txHash: wagerTx,
      });
    }
    return NextResponse.json({ ok: true, escrowAttributed });
  }

  // ── Quit match ──────────────────────────────────────────────────────────
  if (action === "quit") {
    let abortedMatch: ServerMatch | null = null;
    for (let attempt = 0; attempt < 5; attempt++) {
      const match = await getMatch<ServerMatch>(matchId);
      if (!match) return NextResponse.json({ ok: true });
      if (match.mode === "wager") {
        const slotAddress = match[role].address;
        const authError = await requireWagerActionAuth({
          matchId,
          role,
          action: "quit",
          payload: {},
          auth: matchAuth,
          expectedAddress: slotAddress,
        });
        if (authError) return authError;
      }
      match.abortedBy = role;
      match.lastActivity = Date.now();
      closeJoinWindow(match);
      try {
        await setMatch(matchId, match);
        abortedMatch = match;
        break;
      } catch {
        await new Promise(r => setTimeout(r, 50 + Math.random() * 100));
      }
    }
    await Promise.allSettled([
      removeFromOpenMatches(matchId),
      removeOpenMatchSummary(matchId),
    ]);
    if (abortedMatch?.host.address) {
      await clearActiveMatchForAddress(abortedMatch.host.address, matchId).catch(() => {});
    }
    if (abortedMatch?.joiner.address) {
      await clearActiveMatchForAddress(abortedMatch.joiner.address, matchId).catch(() => {});
    }
    return NextResponse.json({ ok: true });
  }

  // ── Commit an order hash (C-01/H-08 commit-reveal — wager + MATCH_AUTH_REQUIRED) ─
  // Step 1 of 2: a player locks in keccak(order‖salt) without revealing the order.
  // Reveal (below, action "reveal") is only accepted once BOTH sides have committed.
  if (["commit", "submit", "reveal"].includes(action ?? "") && authMatch) {
    if (!Number.isInteger(round) || typeof round !== "number" || round < authMatch.round || round > authMatch.round + 1 ||
        (round === authMatch.round + 1 && !authMatch.resolvedSlots)) {
      return NextResponse.json({ error: "Round has changed. Resume the saved match." }, { status: 409 });
    }
    if (modeNeedsEntryTx(authMatch.mode) && (!authMatch.hostWagerTx || !authMatch.joinerWagerTx)) {
      return NextResponse.json({ error: "Both players must complete entry before locking cards" }, { status: 409 });
    }
    const locked = authMatch[role];
    if (locked.orderRound === round && locked.cardIds && JSON.stringify(locked.cardIds) !== JSON.stringify(cardIds)) {
      return NextResponse.json({ error: "Your order is already locked for this round" }, { status: 409 });
    }
  }
  if (action === "commit") {
    if (typeof commit !== "string" || !/^0x[0-9a-fA-F]{64}$/.test(commit)) {
      return NextResponse.json({ error: "commit must be a 0x-prefixed 32-byte hash" }, { status: 400 });
    }
    if (typeof round !== "number" || round < 1) {
      return NextResponse.json({ error: "round must be a positive integer" }, { status: 400 });
    }
    const preMatch = await getMatch<ServerMatch>(matchId);
    if (!preMatch) return NextResponse.json({ error: "Match not found" }, { status: 404 });
    if (!commitRevealActive(preMatch.mode)) {
      return NextResponse.json({ error: "Commit-reveal is not active for this match" }, { status: 400 });
    }
    // Auth once, before the write-retry loop, so a retry can't trip its own replay guard.
    const authError = await requireWagerActionAuth({
      matchId, role, action: "commit", round,
      payload: { commit, round },
      auth: matchAuth, expectedAddress: preMatch[role].address,
    });
    if (authError) return authError;

    for (let attempt = 0; attempt < 5; attempt++) {
      const match = await getMatch<ServerMatch>(matchId);
      if (!match) return NextResponse.json({ error: "Match not found" }, { status: 404 });
      match.lastActivity = Date.now();
      closeJoinWindow(match);
      advanceRoundIfNeeded(match, round);
      const slot = role === "host" ? match.host : match.joiner;
      // A commit is immutable for its round: a second commit is refused so an order
      // can't be swapped after watching the opponent commit.
      if (slot.commitHash && slot.commitRound === round) {
        return NextResponse.json({ error: "Already committed for this round" }, { status: 409 });
      }
      slot.commitHash = commit;
      slot.commitRound = round;
      if (!match.roundSubmitStartedAt) match.roundSubmitStartedAt = Date.now();
      try {
        await setMatch(matchId, match);
        const bothCommitted = !!match.host.commitHash && !!match.joiner.commitHash
          && match.host.commitRound === round && match.joiner.commitRound === round;
        return NextResponse.json({ ok: true, committed: true, bothCommitted });
      } catch {
        await new Promise(r => setTimeout(r, 50 + Math.random() * 100));
      }
    }
    return NextResponse.json({ error: "Could not save commit — please retry" }, { status: 503 });
  }

  // ── Submit card order (with retry to handle concurrency) ────────────────
  // For wager matches under MATCH_AUTH_REQUIRED this arrives as action "reveal"
  // (step 2 of commit-reveal); otherwise it's a plain "submit". Both share the
  // validation + resolution below.
  if (!Array.isArray(cardIds) || cardIds.length !== 5 || cardIds.some((id) => typeof id !== "string")) {
    return NextResponse.json({ error: "cardIds must be an array of 5 card ID strings" }, { status: 400 });
  }
  if (typeof round !== "number" || round < 1) {
    return NextResponse.json({ error: "round must be a positive integer" }, { status: 400 });
  }
  const invalidCard = cardIds.find((id) => !CARDS.find((c) => c.id === id));
  if (invalidCard) {
    return NextResponse.json({ error: `Unknown card: ${invalidCard}` }, { status: 400 });
  }
  // Server-side deck legality (M-05): a legal deck is 5 distinct cards whose
  // total energy fits the submitter's character pool — exactly what the client
  // enforces (gameStore.addCardToSlot). A legitimate client never violates
  // this; rejecting here blocks a forged over-budget or duplicate-stacked deck.
  if (new Set(cardIds as string[]).size !== 5) {
    return NextResponse.json({ error: "A deck must be 5 distinct cards" }, { status: 400 });
  }

  let match: ServerMatch | null = null;
  let saved = false;
  // Captured after match state is saved — fired once outside the retry loop
  let matchEndSnapshot: { hostWon: boolean; m: ServerMatch } | null = null;
  let roundTelemetrySnapshot: {
    hostCharId: string;
    joinerCharId: string;
    hostCardIds: string[];
    joinerCardIds: string[];
    hostWonRound: boolean | null;
    roundDurationMs: number;
    round: number;
  } | null = null;
  let roundProgressSnapshot: {
    round: number;
    slots: SlotResult[];
    hostAddress: string | null;
    joinerAddress: string | null;
    hostUsedCardIds: string[];
    joinerUsedCardIds: string[];
    hostWonMatch: boolean;
    joinerWonMatch: boolean;
  } | null = null;

  for (let attempt = 0; attempt < 5; attempt++) {
    match = await getMatch<ServerMatch>(matchId);
    if (!match) return NextResponse.json({ error: "Match not found" }, { status: 404 });

    // Commit-reveal gate (C-01/H-08): when active, this endpoint accepts only a
    // "reveal", and only after BOTH sides have committed for this round, with the
    // revealed order matching the stored commit. A plaintext "submit" is refused
    // so an order can never reach the server (or resolution) uncommitted.
    const useCommitReveal = commitRevealActive(match.mode);
    if (useCommitReveal) {
      if (action !== "reveal") {
        return NextResponse.json({ error: "This match uses commit-reveal — commit first, then reveal." }, { status: 400 });
      }
      const self = role === "host" ? match.host : match.joiner;
      const other = role === "host" ? match.joiner : match.host;
      if (!self.commitHash || self.commitRound !== round) {
        return NextResponse.json({ error: "Commit your order before revealing." }, { status: 400 });
      }
      if (!other.commitHash || other.commitRound !== round) {
        return NextResponse.json({ error: "Waiting for the opponent to commit." }, { status: 409 });
      }
      if (typeof salt !== "string" || !verifyOrderReveal(cardIds as string[], salt, self.commitHash)) {
        return NextResponse.json({ error: "Reveal does not match your commit." }, { status: 400 });
      }
    } else if (action === "reveal") {
      return NextResponse.json({ error: "Commit-reveal is not active for this match." }, { status: 400 });
    }

    if (match.mode === "wager") {
      const slotAddress = match[role].address;
      const authError = await requireWagerActionAuth({
        matchId,
        role,
        action: useCommitReveal ? "reveal" : "submit",
        round,
        payload: useCommitReveal
          ? { cardIds, round, salt, attunedCardIds: Array.isArray(attunedCardIds) ? attunedCardIds : [] }
          : { cardIds, round, attunedCardIds: Array.isArray(attunedCardIds) ? attunedCardIds : [] },
        auth: matchAuth,
        expectedAddress: slotAddress,
      });
      if (authError) return authError;
    }

    match.lastActivity = Date.now();
    closeJoinWindow(match);

    // Advance to a new round if needed (clears both sides' order + commit state).
    // In commit-reveal the round was already advanced at commit time, so this is
    // a no-op there and the stored commits are preserved for verification.
    advanceRoundIfNeeded(match, round);

    const slot = role === "host" ? match.host : match.joiner;
    // Energy-budget legality (M-05): once the submitter's character is known,
    // the 5 cards' total energy must fit its pool — the same limit the client
    // applies. Skip only if the character isn't registered yet.
    const submitterChar = CHARACTERS.find((c) => c.id === slot.charId);
    if (submitterChar) {
      const energyPool = calcEnergyPool(submitterChar);
      const usedEnergy = (cardIds as string[]).reduce(
        (sum, id) => sum + (CARDS.find((c) => c.id === id)?.energyCost ?? 0), 0);
      if (usedEnergy > energyPool) {
        return NextResponse.json({ error: "Deck exceeds this character's energy budget" }, { status: 400 });
      }
    }
    slot.cardIds = cardIds;
    slot.usedCardIdsThisMatch = Array.from(new Set([...(slot.usedCardIdsThisMatch ?? []), ...cardIds]));
    slot.orderRound = round;
    slot.attunedCardIds = (await getCardProgress(authenticated)).attunedCardIds;
    if (!match.roundSubmitStartedAt) {
      match.roundSubmitStartedAt = Date.now();
    }

    const m = match;
    // Check if both players have submitted for the current round.
    // `!m.resolvedSlots` makes (matchId, round) resolution idempotent (C-01 Phase 4):
    // a round resolves exactly once, so a re-submitted/replayed round can't
    // double-count wins. resolvedSlots is cleared only when the round advances.
    if (
      !m.resolvedSlots &&
      m.host.cardIds &&
      m.joiner.cardIds &&
      m.host.orderRound === m.round &&
      m.joiner.orderRound === m.round
    ) {
      const hostChar   = CHARACTERS.find((c) => c.id === m.host.charId);
      const joinerChar = CHARACTERS.find((c) => c.id === m.joiner.charId);

      if (!hostChar || !joinerChar) {
        return NextResponse.json({ error: "Character data missing — re-select characters" }, { status: 422 });
      }

      const hostCards = m.host.cardIds
        .map((id) => CARDS.find((c) => c.id === id))
        .filter(Boolean) as typeof CARDS;
      const joinerCards = m.joiner.cardIds
        .map((id) => CARDS.find((c) => c.id === id))
        .filter(Boolean) as typeof CARDS;

      const roundDurationMs = match.roundSubmitStartedAt ? Math.max(0, Date.now() - match.roundSubmitStartedAt) : 0;
      const result = resolveRound(hostCards, joinerCards, hostChar, joinerChar, {
        playerAttunedCardIds: m.host.attunedCardIds,
        opponentAttunedCardIds: m.joiner.attunedCardIds,
        playerAttunementBoostAvailable: m.host.attunedCardIds.length > 0 && !m.host.attunementSurgeUsed,
        opponentAttunementBoostAvailable: m.joiner.attunedCardIds.length > 0 && !m.joiner.attunementSurgeUsed,
      });
      m.resolvedSlots = result.slots;
      m.roundSubmitStartedAt = null;
      if (result.slots.some((slotResult) => slotResult.playerAttunementBoosted)) {
        m.host.attunementSurgeUsed = true;
      }
      if (result.slots.some((slotResult) => slotResult.opponentAttunementBoosted)) {
        m.joiner.attunementSurgeUsed = true;
      }
      roundTelemetrySnapshot = {
        hostCharId: hostChar.id,
        joinerCharId: joinerChar.id,
        hostCardIds: m.host.cardIds,
        joinerCardIds: m.joiner.cardIds,
        hostWonRound: result.roundWinner === "player" ? true : result.roundWinner === "opponent" ? false : null,
        roundDurationMs,
        round: m.round,
      };

      if (result.roundWinner === "player") m.hostWins++;
      else if (result.roundWinner === "opponent") m.joinerWins++;

      if (m.hostWins >= 3 || m.joinerWins >= 3) {
        m.completedAt = Date.now();
        m.winnerAddress = m.hostWins >= 3 ? m.host.address : m.joiner.address;
        matchEndSnapshot = { hostWon: m.hostWins >= 3, m: { ...m, host: { ...m.host }, joiner: { ...m.joiner } } };
      }
      roundProgressSnapshot = {
        round: m.round,
        slots: result.slots,
        hostAddress: m.host.address,
        joinerAddress: m.joiner.address,
        hostUsedCardIds: [...(m.host.usedCardIdsThisMatch ?? [])],
        joinerUsedCardIds: [...(m.joiner.usedCardIdsThisMatch ?? [])],
        hostWonMatch: m.hostWins >= 3,
        joinerWonMatch: m.joinerWins >= 3,
      };
    }

    try {
      await setMatch(matchId, match);
      saved = true;
      break; // Success!
    } catch {
      matchEndSnapshot = null; // reset — will be re-computed on next attempt
      // Small random delay before retry
      await new Promise(r => setTimeout(r, 50 + Math.random() * 100));
    }
  }

  if (
    saved &&
    roundTelemetrySnapshot &&
    match &&
    isRankedMultiplayerMode(match.mode) &&
    match.host.address &&
    match.joiner.address
  ) {
    try {
      await recordRankedRoundTelemetry({
        matchId,
        round: roundTelemetrySnapshot.round,
        hostCharId: roundTelemetrySnapshot.hostCharId,
        joinerCharId: roundTelemetrySnapshot.joinerCharId,
        hostCardIds: roundTelemetrySnapshot.hostCardIds,
        joinerCardIds: roundTelemetrySnapshot.joinerCardIds,
        hostWonRound: roundTelemetrySnapshot.hostWonRound,
        roundDurationMs: roundTelemetrySnapshot.roundDurationMs,
      });
    } catch {
      // Best-effort only.
    }
  }

  if (saved && roundProgressSnapshot) {
    try {
      const claimed = await claimCardProgressRound(matchId, roundProgressSnapshot.round);
      if (claimed) {
        if (roundProgressSnapshot.hostAddress) {
          await recordResolvedCardPerformance({
            address: roundProgressSnapshot.hostAddress,
            perspective: "player",
            slots: roundProgressSnapshot.slots,
            matchWon: roundProgressSnapshot.hostWonMatch,
            usedCardIdsForMatchWin: roundProgressSnapshot.hostUsedCardIds,
          });
        }
        if (roundProgressSnapshot.joinerAddress) {
          await recordResolvedCardPerformance({
            address: roundProgressSnapshot.joinerAddress,
            perspective: "opponent",
            slots: roundProgressSnapshot.slots,
            matchWon: roundProgressSnapshot.joinerWonMatch,
            usedCardIdsForMatchWin: roundProgressSnapshot.joinerUsedCardIds,
          });
        }
      }
    } catch {
      // Best-effort only.
    }
  }

  // Fire leaderboard writes once, after the match state is confirmed saved.
  // Wrapped in try/catch so a Redis blip here never breaks the card submission response.
  if (matchEndSnapshot) {
    const { hostWon, m } = matchEndSnapshot;
    const now = new Date().toISOString();
    try {
      // Server-authoritative daily/streak progression for both players (M-07).
      if (m.host.address) await recordPlayerMatchOutcome(m.host.address, hostWon);
      if (m.joiner.address) await recordPlayerMatchOutcome(m.joiner.address, !hostWon);

      // Daily bounty credit, bound to the actual opponent so two wallets owned
      // by one person can't mint points by playing each other all day.
      if (isRankedMultiplayerMode(m.mode)) {
        await recordBountyPoints(
          m.host.address,
          hostWon ? 150 : 25,
          { kind: "pvp", opponent: m.joiner.address },
          m.host.playerName,
        );
        await recordBountyPoints(
          m.joiner.address,
          hostWon ? 25 : 150,
          { kind: "pvp", opponent: m.host.address },
          m.joiner.playerName,
        );
      }
      if (m.host.address && isRankedMultiplayerMode(m.mode)) {
        await recordMatchResult({
          playerAddress: m.host.address,
          playerName: m.host.playerName || undefined,
          won: hostWon,
          pointsEarned: hostWon ? 150 : 25,
          leaderboard: "ranked",
        });
        await recordWeeklyMatch({
          address: m.host.address,
          name: m.host.playerName || null,
          won: hostWon,
          points: hostWon ? 150 : 25,
        }).catch(() => {});
      }
      if (m.host.address && m.host.charId && m.joiner.charId) {
        await recordMatchHistory(m.host.address, {
          id: matchId,
          date: now,
          playerCharId: m.host.charId,
          opponentCharId: m.joiner.charId,
          outcome: hostWon ? "win" : "loss",
          pointsEarned: hostWon ? 150 : 25,
          playerRoundsWon: m.hostWins,
          opponentRoundsWon: m.joinerWins,
        });
      }
      if (m.joiner.address && isRankedMultiplayerMode(m.mode)) {
        await recordMatchResult({
          playerAddress: m.joiner.address,
          playerName: m.joiner.playerName || undefined,
          won: !hostWon,
          pointsEarned: !hostWon ? 150 : 25,
          leaderboard: "ranked",
        });
        await recordWeeklyMatch({
          address: m.joiner.address,
          name: m.joiner.playerName || null,
          won: !hostWon,
          points: !hostWon ? 150 : 25,
        }).catch(() => {});
      }
      if (m.joiner.address && m.joiner.charId && m.host.charId) {
        await recordMatchHistory(m.joiner.address, {
          id: matchId,
          date: now,
          playerCharId: m.joiner.charId,
          opponentCharId: m.host.charId,
          outcome: hostWon ? "loss" : "win",
          pointsEarned: hostWon ? 25 : 150,
          playerRoundsWon: m.joinerWins,
          opponentRoundsWon: m.hostWins,
        });
      }
      if (
        m.host.address &&
        m.joiner.address &&
        m.host.charId &&
        m.joiner.charId &&
        m.completedAt &&
        isRankedMultiplayerMode(m.mode)
      ) {
        await recordRankedMatchTelemetry({
          matchId,
          hostAddress: m.host.address,
          joinerAddress: m.joiner.address,
          hostCharId: m.host.charId,
          joinerCharId: m.joiner.charId,
          hostWonMatch: hostWon,
          createdAt: m.createdAt,
          completedAt: m.completedAt,
        });
      }
    } catch {
      // Best-effort — leaderboard failure must not break the card submission
    }
    // Admission was reserved atomically before entry/play.

    if (m.host.address) {
      await clearActiveMatchForAddress(m.host.address, matchId).catch(() => {});
    }
    if (m.joiner.address) {
      await clearActiveMatchForAddress(m.joiner.address, matchId).catch(() => {});
    }
    await Promise.allSettled([
      removeFromOpenMatches(matchId),
      removeOpenMatchSummary(matchId),
    ]);
  }

  if (!saved) {
    return NextResponse.json({ error: "Failed to save card order — please try again" }, { status: 503 });
  }
  return NextResponse.json({ ok: true, round: match?.round });
}

// DELETE — clean up a finished or abandoned match
export async function DELETE(req: NextRequest, ctx: Ctx) {
  const { matchId } = await ctx.params;
  if (!/^[a-zA-Z0-9_-]{1,160}$/.test(matchId)) return NextResponse.json({ error: "Invalid match ID" }, { status: 400 });
  return withMatchLock<NextResponse>(matchId, () => deleteImpl(req, ctx),
    () => NextResponse.json({ error: "Match is busy — please retry" }, { status: 409 }));
}

async function deleteImpl(req: NextRequest, ctx: Ctx) {
  const { matchId } = await ctx.params;
  if (!/^[a-zA-Z0-9_-]{1,160}$/.test(matchId)) return NextResponse.json({ error: "Invalid match ID" }, { status: 400 });
  const match = await getMatch<ServerMatch>(matchId);
  const identity = await requireGameplaySession(req);
  if (identity instanceof NextResponse) return identity;
  const authenticated = identity.address;
  if (!controlsGameplay(identity, match?.host)) return gameplayDenied();
  if (match?.host.address?.toLowerCase() !== authenticated) return NextResponse.json({ error: "Only the host can remove this match" }, { status: 403 });
  if (match.joiner.charId && !match.completedAt && !match.abortedBy) return NextResponse.json({ error: "Quit the active match first" }, { status: 409 });
  await redis.set(`match-created:${matchId}`, "1");
  await deleteMatch(matchId);
  await Promise.allSettled([
    removeFromOpenMatches(matchId),
    removeOpenMatchSummary(matchId),
  ]);
  if (match?.host.address) {
    await clearActiveMatchForAddress(match.host.address, matchId).catch(() => {});
  }
  if (match?.joiner.address) {
    await clearActiveMatchForAddress(match.joiner.address, matchId).catch(() => {});
  }
  return NextResponse.json({ ok: true });
}
