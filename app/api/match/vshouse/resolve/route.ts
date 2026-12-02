import { requireGameplaySession, controlsGameplay, gameplayDenied, bindingFor } from "../../../../lib/gameplayAuth";
import { NextRequest, NextResponse } from "next/server";
import { redis, isRedisConfigured } from "../../../../lib/redis";
import { CARDS, CHARACTERS, Card } from "../../../../lib/gameData";
import { generateAIOrder, resolveRound, AIRoundContext, RoundOptions } from "../../../../lib/combatEngine";
import { recordMatchResult, recordPlayerMatchOutcome, recordMatchHistory } from "../../../../lib/leaderboard";
import { recordWeeklyMatch } from "../../../../lib/weeklyLadder";
import { recordBountyPoints } from "../../../../lib/bounty";
import { bountyDayUTC, bountyWinsPerDay } from "../../../../lib/bountyConfig";
import { admitGame } from "../../../../lib/gameAdmission";
import { deckViolation } from "../../../../lib/deckValidation";
import { withMatchLock } from "../../../../lib/matchLock";
import { getCardProgress } from "../../../../lib/cardProgressServer";
import { resolveAgentStatus } from "../../../../lib/goodagent-server";
import {
  clampDifficulty,
  effectiveAiDifficulty,
  gateDifficultyByPremium,
  houseMatchPoints,
} from "../../../../lib/houseDifficulty";
import { readOwnedPremium, stripUnownedPremium } from "../../../../lib/premiumOwnership";
import { recordHouseMatchActivity } from "../../../../lib/opsActivity";
import { recordPlayDay } from "../../../../lib/airtimeStreak";
import { claimCardProgressRound, recordResolvedCardPerformance } from "../../../../lib/cardProgressServer";
import { sanitizePlayerName } from "../../../../lib/rateLimit";

export const dynamic = "force-dynamic";

interface HouseMatchState {
  gameplayBinding?: string;
  matchId: string;
  playerRoundsWon: number;
  opponentRoundsWon: number;
  roundNumber: number;
  lastUpdated: number;
  attunementSurgeUsed: boolean;
  usedCardIds: string[];
  previousAiOrderIds: string[];
  /** Pinned by /start for callers whose resolve body carries no roster. */
  playerCharacterId?: string;
  opponentCharacterId?: string;
  /**
   * The difficulty the match STARTED on, pinned at creation and never taken
   * from the request again. Rewards are paid on this.
   *
   * It used to be read from the body every round and the end-of-match reward
   * used whatever the last round sent — so a player could clear four rounds on
   * easy, send hard on the round that won it, and collect the hard reward. Only
   * worth a points bonus today; it would be the whole prize the moment
   * difficulty is worth money.
   *
   * The client still escalates the AI mid-match on purpose (upper chamber, win
   * streaks), so the request may ask for something harder — that is honoured for
   * the AI itself, since it can only make the match harder. It just cannot raise
   * the payout.
   */
  difficulty: 0 | 1 | 2 | 3;
  ultimateUsed?: boolean;
  completed?: boolean;
  lastResponse?: { round: number; fingerprint: string; data: Record<string, unknown> };
}

export async function POST(req: NextRequest) {
  if (req.headers.has("x-agent-key")) return NextResponse.json({ error: "Agent gameplay has been retired", code: "AGENTS_RETIRED" }, { status: 410 });
  let body: {
    matchId: string;
    playerAddress: string;
    playerName: string;
    playerCharacterId: string;
    opponentCharacterId: string;
    playerOrderCardIds: string[];
    difficulty: number;
    wagered: boolean;
    playerUltimateActivated?: boolean;
    attunedCardIds?: string[];
    expectedRound?: number;
  };

  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  if (!body || typeof body !== "object") return NextResponse.json({ error: "Invalid body" }, { status: 400 });
  const {
    matchId,
    playerAddress,
    playerName,
    playerCharacterId,
    opponentCharacterId,
    playerOrderCardIds,
    difficulty = 1,
    wagered = false,
    playerUltimateActivated = false,
    attunedCardIds = [],
  } = body;

  if (typeof playerAddress !== "string" || !/^0x[0-9a-fA-F]{40}$/.test(playerAddress) || typeof matchId !== "string" || !matchId || matchId.length > 160) {
    return NextResponse.json({ error: "Missing required fields" }, { status: 400 });
  }

  const identity = await requireGameplaySession(req, playerAddress);
  if (identity instanceof NextResponse) return identity;
  if (!isRedisConfigured) return NextResponse.json({ error: "Live matches are unavailable" }, { status: 503 });
  if (body.expectedRound !== undefined && (!Number.isInteger(body.expectedRound) || body.expectedRound < 1)) return NextResponse.json({ error: "Invalid expected round" }, { status: 400 });
  const addr = playerAddress.toLowerCase();
  if (await resolveAgentStatus(addr)) return NextResponse.json({ error: "Agent gameplay has been retired", code: "AGENTS_RETIRED" }, { status: 410 });
  return withMatchLock(`house:${addr}`, async () => {
    const sanitizedPlayerName = sanitizePlayerName(playerName);
    const redisKey = `match:vshouse:${addr}`;
    const entryTxHash = null;

    // Premium ownership gates the scoring tiers and decides which cards may
    // legally appear in the deck. Read once per round because the deck arrives
    // once per round; the tier ceiling it implies is pinned into match state at
    // open, so the rounds after the first cost nothing extra to gate.
    const ownedPremium = await readOwnedPremium(addr);

    // 1. Get or Initialize Match State
    let state = await redis.get<HouseMatchState>(redisKey);
    if (state && (!state.completed || state.matchId === matchId) && !controlsGameplay(identity, { address: addr, gameplayBinding: state.gameplayBinding })) return gameplayDenied();
    if (state?.matchId === matchId && state.completed && body.expectedRound === undefined) return NextResponse.json({ error: "Match has already ended" }, { status: 409 });
    const fingerprint = JSON.stringify([playerOrderCardIds, playerCharacterId, opponentCharacterId, difficulty, playerUltimateActivated]);
    if (state?.matchId === matchId && body.expectedRound !== undefined) {
      if (state.lastResponse?.round === body.expectedRound) {
        if (state.lastResponse.fingerprint !== fingerprint) return NextResponse.json({ error: "This round already has a different locked order" }, { status: 409 });
        return NextResponse.json(state.lastResponse.data);
      }
      if (state.completed || state.roundNumber !== body.expectedRound) return NextResponse.json({ error: "Your match has advanced. Resume the saved round.", expectedRound: state.roundNumber }, { status: 409 });
    } else if (body.expectedRound !== undefined && body.expectedRound !== 1) {
      return NextResponse.json({ error: "Match expired. Start a new match." }, { status: 410 });
    }
    if (!state || state.matchId !== matchId) {
      state = {
        gameplayBinding: bindingFor(identity),
        matchId,
        playerRoundsWon: 0,
        opponentRoundsWon: 0,
        roundNumber: 1,
        lastUpdated: Date.now(),
        attunementSurgeUsed: false,
        usedCardIds: [],
        previousAiOrderIds: [],
        // The tier this match PAYS at, pinned for its lifetime and capped by the
        // premium cards the wallet held when it opened — Hard and Boss are bought
        // into. It caps the reward only; the opponent still escalates to the boss
        // for everyone, because the chamber is opt-in and the boss is the boss.
        //
        // Pinning rather than re-deriving each round means a card bought — or
        // traded away — mid-match cannot change a match already in play.
        //
        difficulty: gateDifficultyByPremium(clampDifficulty(difficulty), ownedPremium.length),
      };


    }

    // 2. Prepare Data for Resolution
    //
    // The roster falls back to whatever /start pinned. The game client sends the
    // characters on every round; older clients may rely on the pinned roster.
    const resolvedPlayerCharId = playerCharacterId ?? state.playerCharacterId;
    const resolvedOpponentCharId = opponentCharacterId ?? state.opponentCharacterId;
    const playerChar = CHARACTERS.find((c) => c.id === resolvedPlayerCharId);
    const opponentChar = CHARACTERS.find((c) => c.id === resolvedOpponentCharId);
    if (!playerChar || !opponentChar) return NextResponse.json({ error: "Unknown character" }, { status: 400 });
    if ((state.playerCharacterId && state.playerCharacterId !== playerChar.id) ||
        (state.opponentCharacterId && state.opponentCharacterId !== opponentChar.id)) {
      return NextResponse.json({ error: "Characters cannot change during a match" }, { status: 409 });
    }
    state.playerCharacterId = playerChar.id;
    state.opponentCharacterId = opponentChar.id;
    const illegalDeck = deckViolation(playerOrderCardIds, playerChar);
    if (illegalDeck) return NextResponse.json({ error: illegalDeck }, { status: 400 });
    // Cards are checked against what the wallet actually paid for. Until now the
    // order was mapped straight out of the catalogue, so a request could name any
    // premium card without owning it — harmless while the client was the only
    // caller and the cards were just cards, an open door now that they unlock the
    // scoring tiers.
    const { kept: ownedOrderCardIds, removed: unownedCardIds } = stripUnownedPremium(
      playerOrderCardIds,
      ownedPremium,
    );
    if (unownedCardIds.length > 0) {
      // Refused rather than silently substituted: dropping the cards would leave
      // a short deck and surface as "Invalid match data", which tells the player
      // nothing about why. The client filters premium cards it does not own, so
      // reaching this means a stale unlock list or a hand-made request.
      return NextResponse.json(
        {
          error: "Your deck contains black market cards this wallet does not own.",
          reason: "unowned-premium",
          cards: unownedCardIds,
        },
        { status: 403 },
      );
    }

    const playerOrder = ownedOrderCardIds.map(id => CARDS.find(c => c.id === id)).filter((c): c is Card => !!c);

    if (!playerChar || !opponentChar || playerOrder.length < 5) {
      return NextResponse.json({ error: "Invalid match data" }, { status: 400 });
    }

    if (!(await admitGame(addr, matchId, "house"))) {
      return NextResponse.json({ error: "Your free matches are used up — a season pass unlocks unlimited play.", reason: "needs-pass" }, { status: 402 });
    }
    if (await redis.get(`house-settled:${matchId}:${addr}`)) {
      return NextResponse.json({ error: "Match already completed" }, { status: 409 });
    }
    if (playerUltimateActivated && state.ultimateUsed) {
      return NextResponse.json({ error: "Ultimate already used in this match" }, { status: 409 });
    }
    const progress = await getCardProgress(addr);
    const verifiedAttunedCards = progress.attunedCardIds;
    const roundCtx: AIRoundContext = {
      playerRoundsWon: state.playerRoundsWon,
      opponentRoundsWon: state.opponentRoundsWon,
      playerOrder: playerOrder,
      previousAiOrderIds: state.previousAiOrderIds,
      roundNumber: state.roundNumber,
    };
    // Rewards are paid on the difficulty the match started at. The `??` covers
    // matches already in flight from before difficulty was persisted.
    const rewardDifficulty: 0 | 1 | 2 | 3 = state.difficulty ?? clampDifficulty(difficulty);
    state.difficulty = rewardDifficulty;

    // The premium gate caps what a match PAYS. It must never cap how hard the
    // opponent fights.
    //
    // It briefly did both, and that quietly deleted the House Boss. The upper
    // chamber finale asks for tier 3, and clamping the AI to the player's reward
    // ceiling turned that request into tier 2 for anyone holding fewer than three
    // cards — so the "Boss" they met had none of what makes it the boss: no
    // BOSS_ENERGY_BONUS, no buildBossOrders search, just a Hard opponent wearing
    // the boss's name. One player had beaten the boss in the three weeks before
    // that shipped. Five beat it in the two days after.
    //
    // The reward ceiling still applies, because it is pinned into state.difficulty
    // at match open and read back as rewardDifficulty above. A player who has not
    // bought in can still walk into the chamber and face the real boss — the
    // chamber is opt-in and always was — they are simply paid at the tier they
    // unlocked.
    const aiDifficulty = effectiveAiDifficulty(rewardDifficulty, difficulty);
    const resolvedRound = state.roundNumber;
    state.usedCardIds = Array.from(new Set([...(state.usedCardIds ?? []), ...playerOrderCardIds]));

    // 3. Server-Side Calculations
    const aiOrder = generateAIOrder(opponentChar, playerChar, aiDifficulty, roundCtx);
    state.previousAiOrderIds = aiOrder.map((card) => card.id);

    const opts: RoundOptions = {
      playerLastStand: state.playerRoundsWon === 0 && state.opponentRoundsWon >= 1,
      opponentLastStand: state.opponentRoundsWon === 0 && state.playerRoundsWon >= 1,
      playerUltimateEffect: playerUltimateActivated ? (playerChar.ultimate?.effect ?? undefined) : undefined,
      playerUltimateSlot: 0,
      // AI has a 25% chance to use ultimate if it has one
      opponentUltimateEffect: Math.random() < 0.25 ? (opponentChar.ultimate?.effect ?? undefined) : undefined,
      opponentUltimateSlot: Math.floor(Math.random() * 5),
      playerAttunedCardIds: verifiedAttunedCards,
      playerAttunementBoostAvailable: verifiedAttunedCards.length > 0 && !state.attunementSurgeUsed,
    };

    const resolution = resolveRound(playerOrder, aiOrder, playerChar, opponentChar, opts);
    if (resolution.slots.some((slot) => slot.playerAttunementBoosted)) {
      state.attunementSurgeUsed = true;
    }

    if (playerUltimateActivated) state.ultimateUsed = true;

    // 4. Update State
    if (resolution.roundWinner === "player") state.playerRoundsWon++;
    else if (resolution.roundWinner === "opponent") state.opponentRoundsWon++;

    state.roundNumber++;
    state.lastUpdated = Date.now();

    const isMatchOver = state.playerRoundsWon >= 3 || state.opponentRoundsWon >= 3;
    let pointsEarned = 0;
    // Whether the win actually moved the player's bounty total. A win past the
    // daily allowance still scores on the career leaderboard but adds nothing to
    // the bounty, and with no signal for that the game just looks broken.
    let bountyCounted = false;

    // A finished match settles EXACTLY once.
    //
    // Nothing enforced that: the round state is read, incremented and written
    // back with no guard, so two final-round requests arriving together both saw
    // 2 rounds won, both wrote 3, and both paid out — points, bounty credit and
    // an activity-log entry, twice. It is visible in the log as pairs of entries
    // sharing a matchId a fraction of a second apart, and it inflated live
    // standings on a day the bounty was paying real money.
    //
    // SET NX is the whole guard: the first request through claims the match, any
    // duplicate finds it taken and scores nothing. Storage failures reject
    // settlement so an unavailable guard cannot permit duplicate rewards.
    const settleKey = `house-settled:${matchId}:${addr}`;
    let settledFirst = true;
    if (isMatchOver) {
      try {
        settledFirst = Boolean(await redis.set(settleKey, "1", { nx: true, ex: 60 * 60 * 24 * 30 }));
      } catch {
        return NextResponse.json({ error: "Could not settle match. Please retry." }, { status: 503 });
      }
    }

    // 5. If Match Ended, Update Leaderboard Securely
    if (isMatchOver && settledFirst) {
      const playerWon = state.playerRoundsWon >= 3;
      if (playerWon) {
        // Base win plus a flawless bonus, scaled by the difficulty the match was
        // actually played on. A multiplier rather than a flat bonus so hard mode
        // is a genuinely faster route to the daily bounty, which keeps the reward
        // for difficulty inside the fixed daily pool instead of a separate payout.
        pointsEarned = houseMatchPoints({ won: true, flawless: state.opponentRoundsWon === 0, rewardDifficulty });
      } else {
        pointsEarned = houseMatchPoints({ won: false, flawless: false, rewardDifficulty });
      }

      await recordMatchResult({
        playerAddress: addr,
        playerName: sanitizedPlayerName ?? undefined,
        won: playerWon,
        pointsEarned,
        leaderboard: "casual",
      });

      // Server-authoritative daily/streak progression (M-07) — drives challenges
      // and achievements from the computed outcome, not client-reported stats.
      await recordPlayerMatchOutcome(addr, playerWon).catch(() => {});
      await recordWeeklyMatch({ address: addr, name: sanitizedPlayerName, won: playerWon, points: pointsEarned }).catch(() => {});
      await recordMatchHistory(addr, { id: matchId, date: new Date().toISOString(), playerCharId: playerChar.id,
        opponentCharId: opponentChar.id, outcome: playerWon ? "win" : "loss", pointsEarned,
        playerRoundsWon: state.playerRoundsWon, opponentRoundsWon: state.opponentRoundsWon }).catch(() => {});

      // Daily bounty credit. Capped per day inside recordBountyPoints: a season
      // pass grants unlimited boss matches, so uncapped this would be farmable by
      // volume alone. Leaderboard scoring above is unaffected by the cap.
      bountyCounted = await recordBountyPoints(
        addr,
        pointsEarned,
        { kind: "house", won: playerWon, difficulty: aiDifficulty },
        sanitizedPlayerName,
      );

      // A finished House match is what counts a day toward the airtime streak.
      await recordPlayDay(addr).catch(() => {});

      await recordHouseMatchActivity({
        matchId,
        playerAddress: addr,
        playerName: sanitizedPlayerName,
        playerCharacterId: playerChar.id,
        opponentCharacterId: opponentChar.id,
        difficulty: aiDifficulty,
        chosenDifficulty: rewardDifficulty,
        wagered,
        outcome: playerWon ? "win" : "loss",
        pointsEarned,
        playerRoundsWon: state.playerRoundsWon,
        opponentRoundsWon: state.opponentRoundsWon,
        completedAt: Date.now(),
      }).catch(() => {});

    }

    try {
      const claimed = await claimCardProgressRound(`vshouse:${matchId}:${addr}`, resolvedRound);
      if (claimed) {
        await recordResolvedCardPerformance({
          address: addr,
          perspective: "player",
          slots: resolution.slots,
          matchWon: isMatchOver && state.playerRoundsWon >= 3,
          usedCardIdsForMatchWin: isMatchOver && state.playerRoundsWon >= 3 ? state.usedCardIds : [],
        });
      }
    } catch {
      // Best-effort only.
    }

    const response = {
      ok: true,
      entryTxHash,
      aiOrder,
      slots: resolution.slots,
      totalPlayerKnock: resolution.totalPlayerKnock,
      totalOpponentKnock: resolution.totalOpponentKnock,
      roundWinner: resolution.roundWinner,
      isMatchOver,
      pointsEarned,
      // Only meaningful on a completed win: it means the win scored on the career
      // leaderboard but the daily bounty allowance was already spent.
      bountyCounted,
      // A duplicate settle scores nothing, but it is not the daily cap that
      // stopped it — saying so would show the "didn't beat your top 25" notice
      // on a win that actually did count on the request that got there first.
      bountyCapReached: isMatchOver && settledFirst && state.playerRoundsWon >= 3 && !bountyCounted,
      bountyWinsAllowed: bountyWinsPerDay(bountyDayUTC()),
      playerRoundsWon: state.playerRoundsWon,
      opponentRoundsWon: state.opponentRoundsWon,
      roundNumber: resolvedRound,
      ultimateUsed: !!state.ultimateUsed,
    };
    // Keep the result and next round in the same Redis value. A lost HTTP
    // response can be replayed without regenerating AI cards or scoring twice.
    state.completed = isMatchOver;
    state.lastResponse = { round: resolvedRound, fingerprint, data: response };
    await redis.set(redisKey, state, { ex: 86400 });
    return NextResponse.json(response);
  }, () => NextResponse.json({ error: "Match is busy — please retry" }, { status: 409 })).catch(error => {
    console.error("[house-resolve] Round resolution failed", error);
    return NextResponse.json({ error: "The arena couldn’t resolve your order. Retry your saved round.", code: "ROUND_RESOLUTION_FAILED" }, { status: 503 });
  });
}
