"use client";

import { playerFetch } from "../../lib/playerFetch";

const STUCK_GAME_TIMEOUT_MS = 90_000;
const MATCH_LOADING_DURATION_MS = 2200;

import dynamic from "next/dynamic";
import { useEffect, useLayoutEffect, useRef, useState, useCallback } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { useAccount, useSignMessage } from "wagmi";
import { useGameStore } from "../../lib/gameStore";
import { bountyDayUTC, bountyPausedOn, bountyWinsPerDay } from "../../lib/bountyConfig";
import { HOUSE_BOSS_POINTS_CLEAN, HOUSE_BOSS_POINTS_RETRIED } from "../../lib/houseBossRun";
import { useVsHouseMatchRecorder } from "../../lib/bossEntry";
import { Card, getArenaBackground, CHARACTERS } from "../../lib/gameData";
import { SlotResult } from "../../lib/combatEngine";
import { playSound, stopBgMusic } from "../../lib/soundManager";
import { formatUnits } from "viem";
import { PAYOUT_AMOUNT, DUAL_WAGER_PAYOUT, DUAL_WAGER_PAYOUT_CELO, PAYOUT_AMOUNT_USDT, DUAL_WAGER_PAYOUT_USDT } from "../../lib/cusd";
import { DUAL_WAGER_PAYOUT_GDOLLAR } from "../../lib/gooddollar";
import { ClashCinematic, CLASH_STYLES, clashExtraMs, getTypeColor, getTypeIcon, getTypeBg } from "./ClashCinematic";
import { MatchLoadingScreen } from "../../components/MatchLoadingScreen";
import { MiniPayImage } from "../../components/MiniPayImage";
import { useMobileViewportMode } from "../../lib/mobile";
import { scheduleIdle, useIdleReady, usePageVisibility } from "../../lib/perf";
import { buildPayoutClaimAuthMessage } from "../../lib/treasuryAuth";
import { useMiniPayMode } from "../../lib/premiumPayments";
import { DESIGN_W, DESIGN_H } from "../../lib/designConstants";
import { useMatchActionAuth } from "../../lib/useMatchActionAuth";

const MENU_BG = "/new-assets/gameplay-landing-lite.webp";
const OnboardingCoach = dynamic(() => import("../../components/OnboardingCoach").then(m => ({ default: m.OnboardingCoach })), { ssr: false });
const ShareCard = dynamic(() => import("../../components/ShareCard").then(m => ({ default: m.ShareCard })), { ssr: false });
const HouseWinnerModal = dynamic(() => import("../../components/HouseWinnerModal").then(m => ({ default: m.HouseWinnerModal })), { ssr: false });
const NextFightReveal = dynamic(() => import("../../components/NextFightReveal").then(m => ({ default: m.NextFightReveal })), { ssr: false });

export default function Gameplay() {
  const wrapRef = useRef<HTMLDivElement>(null);
  const router = useRouter();
  const searchParams = useSearchParams();
  const houseWinnerPreview = searchParams.get("houseWinnerPreview") === "1";
  const storePersist = (useGameStore as typeof useGameStore & {
    persist?: {
      hasHydrated?: () => boolean;
      onFinishHydration?: (fn: () => void) => () => void;
    };
  }).persist;
  const [storeHydrated, setStoreHydrated] = useState(
    typeof window !== "undefined" ? (storePersist?.hasHydrated?.() ?? true) : true
  );
  const isMp = useMiniPayMode();
  const isMobileViewport = useMobileViewportMode();
  const pageVisible = usePageVisibility();
  const matchLoadingDurationMs = isMp || isMobileViewport ? 1400 : MATCH_LOADING_DURATION_MS;

  const {
    selectedCharacter,
    opponentCharacter,
    currentOrder,
    opponentOrder,
    roundNumber,
    playerRoundsWon,
    opponentRoundsWon,
    finishRound,
    nextRound,
    resetMatch,
    rematch,
    currentRoundResult,
    matchPhase,
    playerPoints,
    pointsThisRound,
    precomputedRound,
    matchId,
    vsBot,
    playerRole,
    wagerActive,
    wagerCurrency,
    winStreak,
    opponentWagered,
    ultimateActivated,
    ultimateUsed,
    activateUltimate,
    matchesWon,
    matchesPlayed,
    maxWinStreak,
    matchesLost,
    playerAddress,
    playerName,
    opponentName,
    startMatch,
    autoLockOrder,
    matchMode,
    setVsBot,
    setWager,
    setMatchMode,
    markOnboardingStep,
    syncMultiplayerRoundState,
    setSelectedCharacterFromServer,
    setOpponentCharacterFromServer,
    setCurrentOrderFromIds,
    setPrecomputedFromServer,
    setOpponentName,
    activeAttunedCardIds,
    upperChamberActive,
    upperChamberRound,
    upperChamberRetried,
    markUpperChamberRetried,
    advanceUpperChamber,
    addBonusPoints,
    bountyCapReached,
    aiDifficulty,
  } = useGameStore();
  const { address } = useAccount();
  const { signMessageAsync } = useSignMessage();
  const signMatchAction = useMatchActionAuth();
  // Every VS House match goes on-chain, not just the one started from /create.
  // Rematch, new character and the next opponent in a streak all reach the same
  // game and were the reason the registry saw one event per session instead of
  // one per match. Fire-and-forget — see useVsHouseMatchRecorder.
  const recordVsHouseMatch = useVsHouseMatchRecorder();

  const isMatchEnd = matchPhase === "match-end";
  const coachReady = useIdleReady(!isMatchEnd, isMp || isMobileViewport ? 1800 : 1200);

  // Payout state
  const [payoutState, setPayoutState] = useState<"idle" | "loading" | "done" | "error">("idle");
  const [payoutTxHash, setPayoutTxHash] = useState<string | null>(null);

  const playerCards = currentOrder.filter((c): c is Card => c !== null);
  const [revealedSlots, setRevealedSlots] = useState(0);
  const [slotResults, setSlotResults] = useState<SlotResult[]>([]);
  const [isAnimating, setIsAnimating] = useState(false);
  const [showResult, setShowResult] = useState(false);
  const [totalPlayerKnock, setTotalPlayerKnock] = useState(0);
  const [totalOpponentKnock, setTotalOpponentKnock] = useState(0);
  const [flashEffect, setFlashEffect] = useState<"player" | "opponent" | "draw" | null>(null);
  const [clashAnim, setClashAnim] = useState<{ result: SlotResult; fadeOut: boolean } | null>(null);
  const [showBreakdown, setShowBreakdown] = useState(false);
  const [gameStuck, setGameStuck] = useState(false);
  const stuckTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [critBanner, setCritBanner] = useState<"player" | "opponent" | null>(null);
  const [comboBanner, setComboBanner] = useState<"player" | "opponent" | null>(null);
  const [opponentLeft, setOpponentLeft] = useState(false);
  const [playerStreak, setPlayerStreak] = useState(0);
  const [opponentStreak, setOpponentStreak] = useState(0);
  const [matchLoading, setMatchLoading] = useState(true);
  const [showCheatSheet, setShowCheatSheet] = useState(false);
  const [achievementToast, setAchievementToast] = useState<{ id: string; name: string; icon: string; label?: string } | null>(null);
  const achievementQueueRef = useRef<{ id: string; name: string; icon: string; label?: string }[]>([]);
  const [showShareCard, setShowShareCard] = useState(false);
  const [claimingHouseWinner, setClaimingHouseWinner] = useState(false);
  const [houseWinnerError, setHouseWinnerError] = useState<string | null>(null);
  const [houseWinnerPending, setHouseWinnerPending] = useState<string | null>(null);
  const [houseWinnerReward, setHouseWinnerReward] = useState<{ rewardCode: string; rewardUsd: number } | null>(null);
  const [houseWinnerModalOpen, setHouseWinnerModalOpen] = useState(false);
  const [showNextFightReveal, setShowNextFightReveal] = useState(false);
  const [nextFightRevealData, setNextFightRevealData] = useState<{
    defeatedId: string; nextName: string;
  } | null>(null);
  const pendingNextRoundRef = useRef<number>(0);
  const payoutFiredRef = useRef(false);
  const showResultRef = useRef(false);
  const [isShortLandscape, setIsShortLandscape] = useState(false);
  const [isCompactPhone, setIsCompactPhone] = useState(false);
  const [quitArmed, setQuitArmed] = useState(false);
  const [resumeChecked, setResumeChecked] = useState(false);
  const quitArmTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const safeTop = "env(safe-area-inset-top)";
  const safeBottom = "env(safe-area-inset-bottom)";
  const calloutWidth = isCompactPhone ? 420 : 560;
  const combatMessage = slotResults.length > 0 ? slotResults[slotResults.length - 1] : null;

  useEffect(() => {
    if (houseWinnerPreview) return;
    // Guard: never redirect if a match is already in progress.
    // matchPhase="combat"/"loadout"/"round-result"/"match-end" means lockOrder
    // already ran — redirecting here would kill mid-match rounds.
    // playerAddress can be briefly null during wagmi hydration on navigation,
    // so also check that there is no active match phase before bailing out.
    const isActiveMatch =
      matchPhase === "combat" ||
      matchPhase === "loadout" ||
      matchPhase === "round-result" ||
      matchPhase === "match-end";
    if (!vsBot || playerAddress || isActiveMatch) return;
    resetMatch();
    setVsBot(false);
    setMatchMode("vshouse");
    router.replace("/create");
  }, [houseWinnerPreview, matchPhase, playerAddress, resetMatch, router, setMatchMode, setVsBot, vsBot]);

  // Keep showResultRef current so async polling callbacks read the live value.
  useEffect(() => { showResultRef.current = showResult; }, [showResult]);

  // Stuck-game detection: if combat hasn't progressed in 90s, show recovery overlay
  useEffect(() => {
    if (isAnimating || showResult || matchPhase === "match-end") {
      if (stuckTimerRef.current) clearTimeout(stuckTimerRef.current);
      setGameStuck(false);
      return;
    }
    stuckTimerRef.current = setTimeout(() => setGameStuck(true), STUCK_GAME_TIMEOUT_MS);
    return () => { if (stuckTimerRef.current) clearTimeout(stuckTimerRef.current); };
  }, [revealedSlots, isAnimating, showResult, matchPhase]);

  // Brief cinematic loading screen before match starts
  useEffect(() => {
    const t = setTimeout(() => setMatchLoading(false), matchLoadingDurationMs);
    return () => clearTimeout(t);
  }, [matchLoadingDurationMs]);

  // Background polling to detect if opponent quits (multiplayer only)
  useEffect(() => {
    if (vsBot || !matchId || isMatchEnd || opponentLeft) return;

    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const nextPollDelay = () => (!pageVisible ? 9000 : isMp || isMobileViewport ? 5000 : 4000);

    const pollOnce = async () => {
      if (cancelled) return;
      try {
        const res = await playerFetch(`/api/match/${matchId}?role=${playerRole}`);
        const data = await res.json() as {
          abortedBy?: string | null;
          phase?: "waiting-for-opponent" | "resolved" | "lobby" | "timed-out";
          round?: number;
          hostWins?: number;
          opponentWins?: number;
          slots?: Parameters<typeof setPrecomputedFromServer>[0] | null;
          selfCardIds?: string[] | null;
        };
        const opponentRole = playerRole === "host" ? "joiner" : "host";
        if (data.abortedBy === opponentRole) {
          setOpponentLeft(true);
          if (timer) clearTimeout(timer);
          return;
        }
        if (
          typeof data.round === "number" &&
          typeof data.hostWins === "number" &&
          typeof data.opponentWins === "number"
        ) {
          // Read live state after the async fetch — the closure values of
          // matchPhase/showResult may be stale if finishRound() ran while
          // the fetch was in-flight, which would wrongly reset currentRoundResult.
          const liveMatchPhase = useGameStore.getState().matchPhase;
          const shouldRestoreCombat =
            data.phase === "resolved" &&
            liveMatchPhase !== "round-result" &&
            liveMatchPhase !== "match-end" &&
            !showResultRef.current;
          syncMultiplayerRoundState({
            roundNumber: data.round,
            selfWins: data.hostWins,
            opponentWins: data.opponentWins,
            resolvedSlots: shouldRestoreCombat ? data.slots ?? null : null,
          });
        }
        if (typeof data.round === "number" && data.round >= roundNumber && Array.isArray(data.selfCardIds) && data.selfCardIds.length === 5) {
          setCurrentOrderFromIds(data.selfCardIds);
        }
      } catch (e) {
        // ignore polling errors
      }
      if (!cancelled) timer = setTimeout(() => { void pollOnce(); }, nextPollDelay());
    };

    void pollOnce();

    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [isMatchEnd, isMobileViewport, isMp, matchId, matchPhase, opponentLeft, pageVisible, playerRole, setCurrentOrderFromIds, setPrecomputedFromServer, showResult, syncMultiplayerRoundState, vsBot]);

  // Track Zustand store hydration so we don't redirect before persisted state loads
  useEffect(() => {
    if (!storePersist?.onFinishHydration) { setStoreHydrated(true); return; }
    const unsub = storePersist.onFinishHydration(() => setStoreHydrated(true));
    setStoreHydrated(storePersist.hasHydrated?.() ?? true);
    return unsub;
  }, [storePersist]);

  // Music is chosen per route by <GameAudio /> (battle bed here, theme elsewhere).

  useEffect(() => {
    if (houseWinnerPreview) {
      setResumeChecked(true);
      return;
    }
    if (vsBot || !matchId || !playerRole) {
      setResumeChecked(true);
      return;
    }

    let cancelled = false;
    const recover = async () => {
      try {
        const res = await playerFetch(`/api/match/${matchId}?role=${playerRole}`);
        if (!res.ok) return;
        const data = await res.json() as {
          phase: "waiting-for-opponent" | "resolved" | "lobby" | "timed-out";
          round: number;
          hostWins: number;
          opponentWins: number;
          selfCharId?: string | null;
          opponentCharId?: string | null;
          opponentName?: string | null;
          selfCardIds?: string[] | null;
          slots?: Parameters<typeof setPrecomputedFromServer>[0] | null;
        };
        if (cancelled) return;

        if (data.selfCharId) setSelectedCharacterFromServer(data.selfCharId);
        if (data.opponentCharId) setOpponentCharacterFromServer(data.opponentCharId);
        if (data.opponentName !== undefined) setOpponentName(data.opponentName);
        const livePhase = useGameStore.getState().matchPhase;
        const shouldRestoreCombat =
          data.phase === "resolved" &&
          livePhase !== "round-result" &&
          livePhase !== "match-end" &&
          !showResultRef.current;
        syncMultiplayerRoundState({
          roundNumber: data.round,
          selfWins: data.hostWins,
          opponentWins: data.opponentWins,
          resolvedSlots: shouldRestoreCombat ? data.slots ?? null : null,
        });
        if (data.round >= roundNumber && Array.isArray(data.selfCardIds) && data.selfCardIds.length === 5) {
          setCurrentOrderFromIds(data.selfCardIds);
        }
        if (data.phase === "resolved" && data.slots) {
        } else if (data.phase !== "resolved" && matchPhase !== "match-end") {
          router.replace("/loadout");
        }
      } catch {
        // Best-effort only. Existing local state remains the fallback.
      } finally {
        if (!cancelled) setResumeChecked(true);
      }
    };

    void recover();
    return () => {
      cancelled = true;
    };
  }, [
    houseWinnerPreview,
    matchId,
    matchPhase,
    playerRole,
    router,
    setCurrentOrderFromIds,
    setOpponentCharacterFromServer,
    setOpponentName,
    setPrecomputedFromServer,
    setSelectedCharacterFromServer,
    showResult,
    syncMultiplayerRoundState,
    vsBot,
  ]);

  useEffect(() => {
    if (houseWinnerPreview) return;
    // Wait for Zustand persist hydration before checking — avoids false redirect
    // on hard reload when characters briefly appear null before store loads from localStorage.
    if (!storeHydrated) return;
    if (!selectedCharacter || !opponentCharacter) {
      if (!resumeChecked && !vsBot && matchId && playerRole) return;
      const t = setTimeout(() => router.push("/select-character"), 1500);
      return () => clearTimeout(t);
    }
  }, [houseWinnerPreview, storeHydrated, selectedCharacter, opponentCharacter, router, resumeChecked, vsBot, matchId, playerRole]);

  useEffect(() => {
    if (matchPhase === "match-end") {
      markOnboardingStep("finish_match");
    }
  }, [matchPhase, markOnboardingStep]);

  // True only if the page was ALREADY showing a finished match when this
  // component first mounted — i.e. stale state restored from the persisted
  // store, not a match that just ended in front of the player.
  const arrivedOnFinishedMatch = useRef(matchPhase === "match-end").current;

  useEffect(() => {
    if (matchPhase !== "match-end" || typeof window === "undefined") return;
    // Only a restored, already-finished match should be discarded. A match that
    // ends live must keep its result screen.
    //
    // This used to check the navigation type alone, but
    // PerformanceNavigationTiming describes the DOCUMENT load and never changes
    // across client-side routing — so one refresh anywhere earlier in the tab
    // left type = "reload" for the whole session, and every match completed
    // afterwards was reset and bounced to the landing page before its stats
    // could render.
    if (!arrivedOnFinishedMatch) return;
    const navEntry = window.performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined;
    if (navEntry?.type !== "reload") return;
    resetMatch();
    router.replace("/");
  }, [arrivedOnFinishedMatch, matchPhase, resetMatch, router]);

  const applyScale = useCallback(() => {
    if (!wrapRef.current) return;
    const viewport = window.visualViewport;
    const vw = viewport?.width ?? window.innerWidth;
    const vh = viewport?.height ?? window.innerHeight;
    setIsShortLandscape(vw > vh && vh < (isMp ? 820 : 760));
    setIsCompactPhone(Math.min(vw, vh) <= (isMp ? 560 : 430));
    const isPortrait = vh > vw;
    let transform: string;
    if (isPortrait) {
      const s = Math.min(vw / DESIGN_H, vh / DESIGN_W);
      const tx = vw / 2 + (DESIGN_H * s) / 2;
      const ty = vh / 2 - (DESIGN_W * s) / 2;
      transform = `translate(${tx}px, ${ty}px) rotate(90deg) scale(${s})`;
    } else {
      const s = Math.min(vw / DESIGN_W, vh / DESIGN_H);
      const tx = (vw - DESIGN_W * s) / 2;
      const ty = (vh - DESIGN_H * s) / 2;
      transform = `translate(${tx}px, ${ty}px) scale(${s})`;
    }
    wrapRef.current.style.transform = transform;
  }, [isMp]);

  useLayoutEffect(() => {
    applyScale();
    const viewport = window.visualViewport;
    window.addEventListener("resize", applyScale);
    window.addEventListener("orientationchange", applyScale);
    viewport?.addEventListener("resize", applyScale);
    viewport?.addEventListener("scroll", applyScale);
    return () => {
      window.removeEventListener("resize", applyScale);
      window.removeEventListener("orientationchange", applyScale);
      viewport?.removeEventListener("resize", applyScale);
      viewport?.removeEventListener("scroll", applyScale);
    };
  }, [applyScale]);

  // Prefetch next screen so round transitions are less sensitive to poor network.
  useEffect(() => {
    return scheduleIdle(() => {
      void router.prefetch("/loadout");
    }, isMp || isMobileViewport ? 1800 : 1200);
  }, [isMobileViewport, isMp, router]);

  // wrapRef only mounts after matchLoading → false, so re-apply scale then
  useEffect(() => {
    if (!matchLoading) applyScale();
  }, [matchLoading, applyScale]);


  const revealNextSlot = useCallback(() => {
    if (revealedSlots >= 5 || isAnimating) return;
    setIsAnimating(true);

    const idx = revealedSlots;
    const pCard = playerCards[idx];
    const oCard = opponentOrder[idx];
    if (!pCard || !oCard) return;

    const result = precomputedRound?.[idx];
    if (!result) return;

    // Play clash sound + show cinematic. A slot where an ultimate fires plays
    // the character's finisher first, so it runs longer.
    const extra = clashExtraMs(result, selectedCharacter, opponentCharacter);
    playSound("clash");
    setClashAnim({ result, fadeOut: false });

    // After 3.5s start fade-out
    setTimeout(() => setClashAnim({ result, fadeOut: true }), 3500 + extra);

    // After cinematic fully done, commit result to state (4 seconds)
    setTimeout(() => {
      setClashAnim(null);
      setSlotResults((prev) => [...prev, result]);
      setFlashEffect(result.winner);
      setTimeout(() => setFlashEffect(null), 500);
      setTotalPlayerKnock((p) => p + result.playerKnock);
      setTotalOpponentKnock((p) => p + result.opponentKnock);
      setRevealedSlots(idx + 1);
      // Update streaks and trigger banners
      if (result.winner === "player") {
        setPlayerStreak(s => { const next = s + 1; if (next >= 3) setComboBanner("player"); return next; });
        setOpponentStreak(0);
      } else if (result.winner === "opponent") {
        setOpponentStreak(s => { const next = s + 1; if (next >= 3) setComboBanner("opponent"); return next; });
        setPlayerStreak(0);
      }
      if (result.isCrit) { setCritBanner("player"); setTimeout(() => setCritBanner(null), 1200); }
      if (result.isOpponentCrit) { setCritBanner("opponent"); setTimeout(() => setCritBanner(null), 1200); }
      if (result.playerComboBonus || result.opponentComboBonus) {
        setTimeout(() => setComboBanner(null), 1500);
      }
      setTimeout(() => setIsAnimating(false), 300);
    }, 3900 + extra);
  }, [revealedSlots, isAnimating, playerCards, opponentOrder, precomputedRound, selectedCharacter, opponentCharacter]);

  // Auto-reveal all slots with delay
  const autoReveal = useCallback(() => {
    let delay = 0;
    for (let i = revealedSlots; i < 5; i++) {
      const slot = precomputedRound?.[i];
      const extra = slot ? clashExtraMs(slot, selectedCharacter, opponentCharacter) : 0;
      setTimeout(() => {
        const pCard = playerCards[i];
        const oCard = opponentOrder[i];
        if (!pCard || !oCard) return;

        playSound("clash");
        const result = precomputedRound?.[i];
        if (!result) return;

        setClashAnim({ result, fadeOut: false });
        setTimeout(() => setClashAnim({ result, fadeOut: true }), 3500 + extra);

        setTimeout(() => {
          setClashAnim(null);
          setSlotResults((prev) => [...prev, result]);
          setFlashEffect(result.winner);
          setTimeout(() => setFlashEffect(null), 400);
          setTotalPlayerKnock((p) => p + result.playerKnock);
          setTotalOpponentKnock((p) => p + result.opponentKnock);
          setRevealedSlots(i + 1);
        }, 3900 + extra);
      }, delay);
      delay += 4100 + extra;
    }
    setTimeout(() => {
      finishRound();
      setShowResult(true);
      playSound("roundEnd");
    }, delay + 500);
  }, [revealedSlots, playerCards, opponentOrder, finishRound, precomputedRound, selectedCharacter, opponentCharacter]);

  // Show round result after all slots revealed
  useEffect(() => {
    if (revealedSlots === 5 && !showResult && slotResults.length === 5) {
      setTimeout(() => {
        finishRound();
        setShowResult(true);
      }, 1000);
    }
  }, [revealedSlots, showResult, slotResults, finishRound]);

  const handleNextRound = () => {
    playSound("click");
    setRevealedSlots(0);
    setSlotResults([]);
    setShowResult(false);
    setTotalPlayerKnock(0);
    setTotalOpponentKnock(0);
    setPlayerStreak(0);
    setOpponentStreak(0);
    setCritBanner(null);
    setComboBanner(null);
    nextRound();
    router.push("/loadout");
    // Fallback: if app-router navigation stalls due poor connection, force route.
    // This has to stay well clear of a normal mobile transition. At 450ms it was
    // firing during ordinary play, and a hard reload tears down the JS context —
    // including the live Web3Auth instance — so the wallet had to re-init from
    // scratch and the header sat on SIGNING IN mid-match.
    setTimeout(() => {
      if (window.location.pathname.includes("/gameplay")) {
        window.location.replace("/loadout");
      }
    }, 2500);
  };

  const handleClaimPayout = async () => {
    if (!address || !matchId || payoutState !== "idle" || matchMode !== "wager") return;
    setPayoutState("loading");
    try {
      let signature = "";
      const miniPay = isMp;
      if (!miniPay) {
        signature = await signMessageAsync({
          message: buildPayoutClaimAuthMessage(address, matchId, wagerCurrency),
        });
      }
      const res = await fetch("/api/payout", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ matchId, currency: wagerCurrency, address, signature, isMiniPay: miniPay }),
      });
      const data = await res.json() as { txHash?: string; error?: string };
      if (!res.ok || data.error) throw new Error(data.error ?? "Payout failed");
      setPayoutTxHash(data.txHash ?? null);
      setPayoutState("done");
    } catch {
      setPayoutState("error");
    }
  };

  // Sync achievements/challenges after a multiplayer or house match completes.
  useEffect(() => {
    if (matchPhase !== "match-end" || !address) return;
    const won = playerRoundsWon > opponentRoundsWon;
    const ACHIEVEMENT_META: Record<string, { name: string; icon: string }> = {
      first_blood:  { name: "First Blood",   icon: "🩸" },
      warrior:      { name: "Warrior",        icon: "⚔️" },
      veteran:      { name: "Veteran",        icon: "🎖️" },
      on_fire:      { name: "On Fire",        icon: "🔥" },
      unstoppable:  { name: "Unstoppable",    icon: "⚡" },
      centurion:    { name: "Centurion",      icon: "💎" },
      legend:       { name: "Legend",         icon: "👑" },
      iron_will:    { name: "Iron Will",      icon: "🛡️" },
    };
    return scheduleIdle(() => {
      void fetch("/api/achievements", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          address,
          stats: { matchesWon, matchesPlayed, playerPoints, maxWinStreak, matchesLost },
        }),
      }).then((r) => r.json()).then((data: { newlyUnlocked?: string[] }) => {
        const queue = (data.newlyUnlocked ?? []).map((id) => ({
          id,
          name: ACHIEVEMENT_META[id]?.name ?? id,
          icon: ACHIEVEMENT_META[id]?.icon ?? "🏅",
        }));
        if (queue.length === 0) return;
        achievementQueueRef.current = queue;
        setAchievementToast(queue[0]);
        achievementQueueRef.current = queue.slice(1);
      }).catch(() => {});
      void fetch("/api/challenges", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ address, won }),
      }).catch(() => {});
    }, isMp || isMobileViewport ? 2400 : 1400);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [address, isMobileViewport, isMp, matchPhase, matchesLost, matchesPlayed, matchesWon, maxWinStreak, playerPoints, playerRoundsWon, opponentRoundsWon]);

  // Auto-trigger payout when a wager match ends and the local player wins.
  useEffect(() => {
    if (matchPhase !== "match-end" || !wagerActive || !address || !matchId || matchMode !== "wager") return;
    const won = playerRoundsWon > opponentRoundsWon;
    if (!won || payoutFiredRef.current) return;
    payoutFiredRef.current = true;
    void handleClaimPayout();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [matchMode, matchPhase]);

  const handleBackToMenu = () => {
    playSound(isMatchEnd ? "gameOver" : "click");
    
    if (!vsBot && matchId && playerRole && !isMatchEnd) {
      // Explicitly tell the server we're leaving
      void (async () => {
        const matchAuth = matchMode === "wager" && playerAddress
          ? await signMatchAction({
              address: playerAddress,
              matchId,
              role: playerRole,
              action: "quit",
              payload: {},
            })
          : undefined;
        await playerFetch(`/api/match/${matchId}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "quit", role: playerRole, matchAuth }),
        }).catch(() => {});
      })();
    }

    resetMatch();
    stopBgMusic();
    // Hard navigation guarantees we always land on home from any gameplay state.
    window.location.href = "/";
  };

  const handleQuitClick = () => {
    if (quitArmed) {
      if (quitArmTimerRef.current) clearTimeout(quitArmTimerRef.current);
      setQuitArmed(false);
      handleBackToMenu();
      return;
    }
    setQuitArmed(true);
    if (quitArmTimerRef.current) clearTimeout(quitArmTimerRef.current);
    quitArmTimerRef.current = setTimeout(() => setQuitArmed(false), 2500);
  };

  useEffect(() => () => {
    if (quitArmTimerRef.current) clearTimeout(quitArmTimerRef.current);
  }, []);

  const handleNextOpponent = useCallback(async () => {
    playSound("click");
    if (vsBot) {
      if (upperChamberActive) {
        if (upperChamberRound < 4) {
          // Show story reveal before advancing to next fighter.
          const chamberOrder = ["kaira", "kenji", "riven", "zane", "elara"];
          const nextRound = upperChamberRound + 1;
          const nextCharData = CHARACTERS.find(c => c.id === chamberOrder[nextRound])!;
          pendingNextRoundRef.current = nextRound;
          setNextFightRevealData({
            defeatedId: chamberOrder[upperChamberRound],
            nextName: nextCharData.name,
          });
          setShowNextFightReveal(true);
          return;
        }
        if (houseWinnerReward) {
            setHouseWinnerModalOpen(true);
            return;
          }
          if (!selectedCharacter || !opponentCharacter || !matchId) return;
          setClaimingHouseWinner(true);
          setHouseWinnerError(null);
          try {
            const res = await fetch("/api/house-winner", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                matchId,
                playerAddress: address ?? playerAddress,
                playerName,
                playerCharacterId: selectedCharacter.id,
                opponentCharacterId: opponentCharacter.id,
              }),
            });
            const data = await res.json().catch(() => ({})) as { rewardCode?: string; rewardUsd?: number; pending?: boolean; retried?: boolean; pointsAwarded?: number; message?: string; error?: string };
            // Cleared the chamber, but on a rematch: points only, no code.
            if (res.ok && data.retried) {
              addBonusPoints(data.pointsAwarded ?? 0);
              setHouseWinnerPending(data.message ?? "Chamber cleared — this run pays points only.");
              return;
            }
            // Win recorded, reward pending manual verification (no auto-code).
            if (res.ok && data.pending) {
              addBonusPoints(data.pointsAwarded ?? 0);
              setHouseWinnerPending(data.message ?? "Your House win is recorded! Rewards are verified and sent on Telegram.");
              return;
            }
            if (!res.ok || !data.rewardCode || !data.rewardUsd) {
              throw new Error(data.error ?? "Could not verify this House win right now.");
            }
            addBonusPoints(data.pointsAwarded ?? 0);
            setHouseWinnerReward({ rewardCode: data.rewardCode, rewardUsd: data.rewardUsd });
            setHouseWinnerModalOpen(true);
          } catch (err) {
            setHouseWinnerError(err instanceof Error ? err.message : "Could not verify this House win right now.");
          } finally {
            setClaimingHouseWinner(false);
          }
        return;
      }
      recordVsHouseMatch(address, isMp, aiDifficulty);
      resetMatch();
      setVsBot(true);
      setMatchMode("vshouse");
      router.push("/select-character");
      return;
    }
    // Reset all local combat state
    setRevealedSlots(0);
    setSlotResults([]);
    setShowResult(false);
    setTotalPlayerKnock(0);
    setTotalOpponentKnock(0);
    setPlayerStreak(0);
    setOpponentStreak(0);
    setCritBanner(null);
    setComboBanner(null);
    setShowBreakdown(false);
    setShowShareCard(false);
    setPayoutState("idle");
    setPayoutTxHash(null);
    // Pick new opponent and auto-lock cards
    startMatch();
    void autoLockOrder().catch(() => router.push("/loadout"));
    // Re-show loading screen
    setMatchLoading(true);
    setTimeout(() => setMatchLoading(false), matchLoadingDurationMs);
  }, [addBonusPoints, address, advanceUpperChamber, autoLockOrder, houseWinnerReward, matchId, matchLoadingDurationMs, opponentCharacter, playerAddress, playerName, resetMatch, router, selectedCharacter, setMatchMode, setVsBot, startMatch, upperChamberActive, upperChamberRound, vsBot]);

  const player = selectedCharacter;
  const opponent = opponentCharacter;

  // Calculate HP bars based on knock
  const maxHP = 40;
  const playerHP = Math.max(0, maxHP - totalOpponentKnock);
  const opponentHP = Math.max(0, maxHP - totalPlayerKnock);

  // When round ends, drain the loser's HP to 0
  const roundWinner = currentRoundResult?.roundWinner;
  const displayPlayerHP = showResult && roundWinner === "opponent" ? 0 : playerHP;
  const displayOpponentHP = showResult && roundWinner === "player" ? 0 : opponentHP;

  const payoutTokenSymbol = wagerCurrency === "celo" ? "CELO" : wagerCurrency === "gdollar" ? "G$" : wagerCurrency === "usdt" ? "USDT" : wagerCurrency === "usdc" ? "USDC" : "USDm";
  const effectivePayoutAmt =
    opponentWagered
      ? (wagerCurrency === "gdollar" ? DUAL_WAGER_PAYOUT_GDOLLAR : wagerCurrency === "celo" ? DUAL_WAGER_PAYOUT_CELO : wagerCurrency === "usdt" ? DUAL_WAGER_PAYOUT_USDT : DUAL_WAGER_PAYOUT)
      : wagerCurrency === "usdt" ? PAYOUT_AMOUNT_USDT : PAYOUT_AMOUNT;
  const payoutAmountDisplay = `${formatUnits(effectivePayoutAmt, wagerCurrency === "usdt" || wagerCurrency === "usdc" ? 6 : 18)} ${payoutTokenSymbol}`;
  const isGDollar = wagerCurrency === "gdollar";
  const payoutSteps = [
    { key: "submitted", label: "Submitted", done: payoutState === "loading" || payoutState === "done" },
    { key: "confirmed", label: "Confirmed", done: payoutState === "done" },
    { key: "streamed", label: "Settled", done: payoutState === "done" },
  ];
  const isLastStand = playerRoundsWon === 0 && opponentRoundsWon >= 2;

  if (!selectedCharacter || !opponentCharacter) {
    if (houseWinnerPreview) {
      return (
        <div style={{ position: "fixed", inset: 0, background: "#050810" }}>
          <HouseWinnerModal
            rewardCode="HOUSE-5X5WIN"
            rewardUsd={5}
            isMiniPay={isMp}
            onClose={() => router.push("/")}
          />
        </div>
      );
    }
    // After quit, resetMatch() sets matchPhase→"idle" before navigation fires.
    // Show plain black rather than the VS loading screen so it doesn't flash
    // in portrait (MatchLoadingScreen has no landscape rotation outside the canvas).
    if (matchPhase === "idle") return <div style={{ position: "fixed", inset: 0, background: "#050810" }} />;
    return <MatchLoadingScreen playerName="—" opponentName="—" />;
  }

  const BG_MAIN = getArenaBackground(selectedCharacter.id, opponentCharacter.id);

  return (
    <div style={{ width: "100vw", height: "100vh", overflow: "hidden", position: "fixed", backgroundColor: "#000", fontFamily: "var(--font-space-grotesk), sans-serif" }}>
      {/* Inject clash animation keyframes */}
      <style dangerouslySetInnerHTML={{ __html: CLASH_STYLES + `
        @keyframes achieveIn {
          from { opacity: 0; transform: translateX(-50%) translateY(24px) scale(0.88); }
          to   { opacity: 1; transform: translateX(-50%) translateY(0)    scale(1);    }
        }
        @keyframes popIn {
          0%   { opacity: 0; transform: scale(0.95); }
          100% { opacity: 1; transform: scale(1); }
        }
      ` }} />
      <div ref={wrapRef}
        data-ao-frame="" style={{ width: DESIGN_W, height: DESIGN_H, position: "absolute", top: 0, left: 0, transformOrigin: "top left", willChange: "transform", transform: "var(--ao-tr)" }}>

        {/* VS loading screen — inside the canvas so it gets the portrait rotation */}
        {matchLoading && (
          <MatchLoadingScreen
            playerName={playerName || selectedCharacter.name}
            opponentName={opponentName || opponentCharacter.name}
            matchId={matchId}
            playerColor={selectedCharacter.color}
            opponentColor={opponentCharacter.color}
            playerPortrait={selectedCharacter.standingArt}
            opponentPortrait={opponentCharacter.standingArt}
            arenaBackground={BG_MAIN}
            label="MATCH STARTING…"
          />
        )}

        {/* Background */}
        <div style={{ position: "absolute", inset: 0 }}>
          <MiniPayImage
            src={BG_MAIN}
            alt=""
            minipayWidth={1280}
            minipayQuality={58}
            priority
            style={{ position: "absolute", inset: 0, width: "100%", height: "100%", objectFit: "cover" }}
          />
          <div
            style={{
              position: "absolute",
              inset: 0,
              background: "linear-gradient(180deg, rgba(2,6,23,0.44) 0%, rgba(2,6,23,0.14) 40%, rgba(2,6,23,0.72) 100%)",
              pointerEvents: "none",
            }}
          />
        </div>


        {/* Flash Effect */}
        {flashEffect && (
          <div style={{
            position: "absolute", inset: 0, zIndex: 50, pointerEvents: "none",
            backgroundColor: flashEffect === "player" ? "rgba(6,168,249,0.15)" : flashEffect === "opponent" ? "rgba(249,6,168,0.15)" : "rgba(255,255,255,0.08)",
            transition: "opacity 0.3s ease",
          }} />
        )}

        {/* Centered combat callouts */}
        {(critBanner || comboBanner || (isLastStand && !isMatchEnd) || combatMessage) && (
          <div style={{
            position: "absolute",
            top: isCompactPhone ? "35%" : "33%",
            left: "50%",
            transform: "translate(-50%, -50%)",
            width: calloutWidth,
            zIndex: 80,
            pointerEvents: "none",
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            gap: 10,
          }}>
            {critBanner && (
              <div style={{
                width: "100%",
                padding: isCompactPhone ? "12px 18px" : "14px 24px",
                background: critBanner === "player"
                  ? "linear-gradient(135deg, rgba(249,115,22,0.24), rgba(15,25,40,0.94))"
                  : "linear-gradient(135deg, rgba(239,68,68,0.22), rgba(15,25,40,0.94))",
                border: `1.5px solid ${critBanner === "player" ? "rgba(249,115,22,0.7)" : "rgba(239,68,68,0.7)"}`,
                borderRadius: 10,
                boxShadow: `0 0 26px ${critBanner === "player" ? "rgba(249,115,22,0.22)" : "rgba(239,68,68,0.22)"}`,
                backdropFilter: "blur(14px)",
                textAlign: "center",
                animation: "critPop 0.3s ease-out",
              }}>
                <div style={{ fontSize: 10, fontWeight: 800, color: critBanner === "player" ? "#fdba74" : "#fca5a5", letterSpacing: 2.5, textTransform: "uppercase", marginBottom: 4 }}>
                  Impact Window
                </div>
                <div style={{ fontSize: isCompactPhone ? 20 : 24, fontWeight: 900, color: "#fff", letterSpacing: 1.4, textTransform: "uppercase", textShadow: `0 0 14px ${critBanner === "player" ? "rgba(249,115,22,0.55)" : "rgba(239,68,68,0.55)"}` }}>
                  {critBanner === "player" ? "Critical Hit" : "Opponent Critical"}
                </div>
              </div>
            )}
            {comboBanner && (
              <div style={{
                width: "100%",
                padding: isCompactPhone ? "10px 18px" : "12px 22px",
                background: comboBanner === "player"
                  ? "linear-gradient(135deg, rgba(251,191,36,0.2), rgba(15,25,40,0.92))"
                  : "linear-gradient(135deg, rgba(167,139,250,0.2), rgba(15,25,40,0.92))",
                border: `1.5px solid ${comboBanner === "player" ? "rgba(251,191,36,0.55)" : "rgba(167,139,250,0.55)"}`,
                borderRadius: 10,
                boxShadow: `0 0 22px ${comboBanner === "player" ? "rgba(251,191,36,0.18)" : "rgba(167,139,250,0.18)"}`,
                backdropFilter: "blur(14px)",
                textAlign: "center",
                animation: "critPop 0.3s ease-out",
              }}>
                <div style={{ fontSize: 10, fontWeight: 800, color: comboBanner === "player" ? "#fde68a" : "#ddd6fe", letterSpacing: 2.2, textTransform: "uppercase", marginBottom: 3 }}>
                  Sequence Pressure
                </div>
                <div style={{ fontSize: isCompactPhone ? 16 : 18, fontWeight: 900, color: "#fff", letterSpacing: 1.3, textTransform: "uppercase" }}>
                  {comboBanner === "player" ? "Combo Streak +3" : "Opponent Combo +3"}
                </div>
              </div>
            )}
            {isLastStand && !isMatchEnd && (
              <div style={{
                width: "100%",
                padding: isCompactPhone ? "9px 16px" : "10px 18px",
                background: "linear-gradient(135deg, rgba(239,68,68,0.18), rgba(15,25,40,0.9))",
                border: "1.5px solid rgba(239,68,68,0.45)",
                borderRadius: 10,
                boxShadow: "0 0 18px rgba(239,68,68,0.14)",
                backdropFilter: "blur(14px)",
                textAlign: "center",
                animation: "pulse 1.5s ease-in-out infinite",
              }}>
                <div style={{ fontSize: 10, fontWeight: 800, color: "#fca5a5", letterSpacing: 2.2, textTransform: "uppercase", marginBottom: 3 }}>
                  Last Chance
                </div>
                <div style={{ fontSize: isCompactPhone ? 14 : 15, fontWeight: 900, color: "#fff", letterSpacing: 1.2, textTransform: "uppercase" }}>
                  +20% Knock Boost Active
                </div>
              </div>
            )}
            {combatMessage && (
              <div key={slotResults.length} style={{
                width: "100%",
                padding: isCompactPhone ? "12px 18px" : "14px 24px",
                borderRadius: 10,
                backgroundColor: "rgba(15,25,40,0.92)",
                border: `1.5px solid ${
                  combatMessage.winner === "player"
                    ? "rgba(6,168,249,0.5)"
                    : combatMessage.winner === "opponent"
                      ? `${opponent?.color || "#f906a8"}80`
                      : "rgba(251,191,36,0.5)"
                }`,
                boxShadow: `0 0 24px ${
                  combatMessage.winner === "player"
                    ? "rgba(6,168,249,0.16)"
                    : combatMessage.winner === "opponent"
                      ? `${opponent?.color || "#f906a8"}22`
                      : "rgba(251,191,36,0.16)"
                }`,
                backdropFilter: "blur(14px)",
                textAlign: "center",
              }}>
                <div style={{
                  fontSize: 10,
                  fontWeight: 800,
                  letterSpacing: 2.2,
                  color: combatMessage.winner === "player" ? "#7dd3fc" : combatMessage.winner === "opponent" ? "#f9a8d4" : "#fcd34d",
                  textTransform: "uppercase",
                  marginBottom: 4,
                }}>
                  Slot Resolution
                </div>
                <div style={{
                  fontSize: isCompactPhone ? 15 : 18,
                  fontWeight: 800,
                  color: "#fff",
                  letterSpacing: 0.35,
                  lineHeight: 1.45,
                  textShadow: `0 0 10px ${
                    combatMessage.winner === "player"
                      ? "rgba(6,168,249,0.3)"
                      : combatMessage.winner === "opponent"
                        ? `${opponent?.color || "#f906a8"}55`
                        : "rgba(251,191,36,0.28)"
                  }`,
                }}>
                  {combatMessage.description}
                </div>
              </div>
            )}
          </div>
        )}

        {/* Bottom Left Controls */}
        <div style={{ position: "absolute", bottom: `calc(${safeBottom} + ${isShortLandscape ? 24 : 16}px)`, left: isCompactPhone ? 20 : 32, zIndex: 20, display: "flex", gap: 12 }}>
          {!isMatchEnd && (
            <button
              onClick={handleQuitClick}
              style={{
                display: "flex", alignItems: "center", gap: 6,
                padding: isCompactPhone ? "9px 14px" : "6px 14px",
                background: quitArmed ? "rgba(239,68,68,0.2)" : "rgba(0,0,0,0.6)",
                border: quitArmed ? "1px solid rgba(239,68,68,0.6)" : "1px solid rgba(255,255,255,0.1)",
                borderRadius: 4, cursor: "pointer", fontFamily: "inherit",
                backdropFilter: "blur(6px)",
                transition: "all 0.2s ease",
              }}
            >
              <span className="material-icons" style={{ fontSize: isCompactPhone ? 18 : 14, color: quitArmed ? "#fca5a5" : "#6b7280" }}>arrow_back</span>
              <span style={{ fontSize: isCompactPhone ? 11 : 10, fontWeight: 700, color: quitArmed ? "#fca5a5" : "#6b7280", letterSpacing: 1, textTransform: "uppercase" }}>
                {quitArmed ? "PRESS AGAIN TO QUIT" : "QUIT"}
              </span>
            </button>
          )}
        </div>

        {!isMatchEnd && coachReady && <OnboardingCoach style={{ position: "absolute", top: `calc(${safeTop} + 90px)`, right: 20, zIndex: 18 }} accent="#4ade80" />}

        {/* ── HUD ──────────────────────────────────────────── */}
        <div style={{ position: "absolute", top: `calc(${safeTop} + 16px)`, left: 32, right: 32, display: "flex", alignItems: "flex-start", gap: 12, zIndex: 10 }}>

          {/* P1 block */}
          <div style={{ flex: 1, backgroundColor: "rgba(0,0,0,0.55)", backdropFilter: "blur(6px)", border: "1px solid rgba(6,168,249,0.15)", borderRadius: 4, padding: "10px 14px" }}>
            <div style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between", marginBottom: 8 }}>
              <span style={{ fontSize: 20, fontWeight: 700, letterSpacing: "-0.5px", color: "white", textTransform: "uppercase", textShadow: "0 0 12px rgba(6,168,249,0.6)" }}>{playerName || player?.name || "PLAYER"}</span>
              <span style={{ fontSize: 10, letterSpacing: "1px", fontWeight: 500, color: "rgba(255,255,255,0.4)", textTransform: "uppercase" }}>{player?.className}</span>
            </div>
            <div style={{ position: "relative", height: 16, backgroundColor: "rgba(0,0,0,0.7)", border: "1px solid rgba(6,168,249,0.2)", borderRadius: 2, overflow: "hidden" }}>
              <div style={{ position: "absolute", inset: 0, background: "linear-gradient(90deg, #034e75 0%, #06a8f9 60%, #06d4f9 100%)", boxShadow: "inset 0 1px 0 rgba(255,255,255,0.15)", transform: `scaleX(${displayPlayerHP / maxHP})`, transformOrigin: "left center", transition: "transform 0.8s ease", willChange: "transform" }} />
              <div style={{ position: "absolute", inset: 0, background: "repeating-linear-gradient(90deg, transparent 0px, transparent 28px, rgba(0,0,0,0.15) 28px, rgba(0,0,0,0.15) 30px)" }} />
            </div>
            <div style={{ display: "flex", gap: 5, marginTop: 7 }}>
              {[0, 1, 2].map((i) => (
                <div key={i} style={{ width: 8, height: 8, borderRadius: "50%", backgroundColor: i < playerRoundsWon ? "#06a8f9" : "transparent", border: "1.5px solid rgba(6,168,249,0.6)", boxShadow: i < playerRoundsWon ? "0 0 8px #06a8f9" : "none" }} />
              ))}
            </div>
          </div>

          {/* Centre: Round + Timer */}
          <div style={{ display: "flex", flexDirection: "column", alignItems: "center", minWidth: 120, paddingTop: 2 }}>
            <div style={{ backgroundColor: "rgba(0,0,0,0.6)", border: "1px solid rgba(255,255,255,0.08)", borderRadius: 3, padding: "2px 14px 4px", marginBottom: 4, backdropFilter: "blur(4px)", position: "relative" }}>
              <button 
                onClick={() => setShowCheatSheet(true)}
                style={{ position: "absolute", top: -8, right: -24, width: 22, height: 22, borderRadius: "50%", background: "rgba(86,164,203,0.2)", border: "1px solid #56a4cb", color: "#b9e7f4", fontSize: 12, fontWeight: 900, cursor: "pointer", display: "flex", alignItems: "center", justifyContent: "center", boxShadow: "0 0 10px rgba(86,164,203,0.3)" }}
                title="How to Play / Elements Cheat Sheet"
              >
                ?
              </button>
              <span style={{ fontSize: 9, letterSpacing: "3px", fontWeight: 700, color: "rgba(255,255,255,0.35)", textTransform: "uppercase", display: "block", textAlign: "center" }}>ROUND</span>
              <span style={{ fontSize: 36, lineHeight: "34px", fontWeight: 700, letterSpacing: "-2px", color: "white", display: "block", textAlign: "center" }}>{roundNumber}</span>
            </div>
            <div style={{ backgroundColor: "rgba(0,0,0,0.75)", border: "1px solid rgba(255,255,255,0.12)", borderRadius: 3, padding: "4px 18px", backdropFilter: "blur(4px)" }}>
              <span style={{ fontSize: 12, fontWeight: 700, letterSpacing: "2px", color: "rgba(255,255,255,0.5)", textTransform: "uppercase", textAlign: "center", display: "block" }}>
                SLOT {Math.min(revealedSlots + 1, 5)} / 5
              </span>
            </div>
          </div>

          {/* P2 block */}
          <div style={{ flex: 1, backgroundColor: "rgba(0,0,0,0.55)", backdropFilter: "blur(6px)", border: `1px solid ${opponent?.color || "#f906a8"}15`, borderRadius: 4, padding: "10px 14px" }}>
            <div style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between", marginBottom: 8 }}>
              <span style={{ fontSize: 10, letterSpacing: "1px", fontWeight: 500, color: "rgba(255,255,255,0.4)", textTransform: "uppercase" }}>{opponent?.className}</span>
              <span style={{ fontSize: 20, fontWeight: 700, letterSpacing: "-0.5px", color: "white", textTransform: "uppercase", textShadow: `0 0 12px ${opponent?.color || "#f906a8"}99` }}>{opponentName || opponent?.name || "OPPONENT"}</span>
            </div>
            <div style={{ position: "relative", height: 16, backgroundColor: "rgba(0,0,0,0.7)", border: `1px solid ${opponent?.color || "#f906a8"}33`, borderRadius: 2, overflow: "hidden" }}>
              <div style={{ position: "absolute", inset: 0, background: `linear-gradient(270deg, ${opponent?.color || "#f906a8"}88 0%, ${opponent?.color || "#f906a8"} 60%, ${opponent?.color || "#f906d4"} 100%)`, boxShadow: "inset 0 1px 0 rgba(255,255,255,0.15)", transform: `scaleX(${displayOpponentHP / maxHP})`, transformOrigin: "left center", transition: "transform 0.8s ease", willChange: "transform" }} />
              <div style={{ position: "absolute", inset: 0, background: "repeating-linear-gradient(90deg, transparent 0px, transparent 28px, rgba(0,0,0,0.15) 28px, rgba(0,0,0,0.15) 30px)" }} />
            </div>
            <div style={{ display: "flex", gap: 5, marginTop: 7, justifyContent: "flex-end" }}>
              {[0, 1, 2].map((i) => (
                <div key={i} style={{ width: 8, height: 8, borderRadius: "50%", backgroundColor: i < opponentRoundsWon ? (opponent?.color || "#f906a8") : "transparent", border: `1.5px solid ${opponent?.color || "#f906a8"}99`, boxShadow: i < opponentRoundsWon ? `0 0 8px ${opponent?.color}` : "none" }} />
              ))}
            </div>
          </div>
        </div>

        {/* ── Total Points Panel ───────────────────────────── */}
        <div style={{ position: "absolute", top: `calc(${safeTop} + 96px)`, left: 32, zIndex: 10, backgroundColor: "rgba(0,0,0,0.55)", backdropFilter: "blur(6px)", border: "1px solid rgba(251,191,36,0.3)", borderRadius: 4, padding: "8px 16px", display: "flex", alignItems: "center", gap: 12 }}>
          <span className="material-icons" style={{ color: "#fbbf24", fontSize: 22, textShadow: "0 0 10px rgba(251,191,36,0.6)" }}>stars</span>
          <div style={{ display: "flex", flexDirection: "column" }}>
            <span style={{ fontSize: 9, letterSpacing: 1, color: "rgba(255,255,255,0.6)", textTransform: "uppercase", fontWeight: 700 }}>Total Score</span>
            <span style={{ fontSize: 22, fontWeight: 800, color: "#fbbf24", fontVariantNumeric: "tabular-nums", lineHeight: 1, textShadow: "0 0 12px rgba(251,191,36,0.4)" }}>
              {playerPoints.toLocaleString()}
            </span>
          </div>
        </div>

        {/* ── Ultimate Ability Button ──────────────────────── */}
        {player?.ultimate && !ultimateUsed && (
          <div style={{ position: "absolute", top: `calc(${safeTop} + 96px)`, right: 32, zIndex: 10 }}>
            <button
              onClick={() => { if (!ultimateActivated && !isAnimating) { activateUltimate(); playSound("click"); } }}
              disabled={ultimateActivated || isAnimating || revealedSlots > 0}
              style={{
                display: "flex", alignItems: "center", gap: 8,
                padding: "8px 16px",
                background: ultimateActivated
                  ? `linear-gradient(135deg, ${player.color}33, ${player.color}15)`
                  : `linear-gradient(135deg, ${player.color}22, ${player.color}0a)`,
                border: `1.5px solid ${ultimateActivated ? player.color : `${player.color}60`}`,
                borderRadius: 4,
                cursor: ultimateActivated || revealedSlots > 0 ? "not-allowed" : "pointer",
                backdropFilter: "blur(6px)",
                opacity: revealedSlots > 0 ? 0.4 : 1,
                transition: "all 0.2s ease",
                boxShadow: ultimateActivated ? `0 0 20px ${player.color}50` : "none",
                fontFamily: "inherit",
              }}
            >
              <span style={{ fontSize: 16 }}>⚡</span>
              <div style={{ display: "flex", flexDirection: "column", gap: 1 }}>
                <span style={{
                  fontSize: 9, fontWeight: 700, letterSpacing: 2, textTransform: "uppercase",
                  color: ultimateActivated ? player.color : `${player.color}cc`,
                }}>ULTIMATE</span>
                <span style={{ fontSize: 10, fontWeight: 600, color: "rgba(255,255,255,0.7)" }}>
                  {player.ultimate.name}
                </span>
              </div>
              {ultimateActivated && (
                <span style={{
                  fontSize: 9, fontWeight: 800, letterSpacing: 1.5, color: "#4ade80",
                  textTransform: "uppercase", animation: "ko-dot-pulse 1s ease-in-out infinite",
                }}>ACTIVE</span>
              )}
            </button>
            {!ultimateActivated && revealedSlots === 0 && (
              <p style={{ fontSize: 8, color: "rgba(255,255,255,0.3)", letterSpacing: 1, marginTop: 4, textAlign: "center" }}>
                {player.ultimate.description}
              </p>
            )}
          </div>
        )}

        {/* ── Combat Resolution Area ────────────────────────── */}
        <div style={{ position: "absolute", top: `calc(${safeTop} + 120px)`, left: 0, right: 0, bottom: isShortLandscape ? 292 : 270, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "flex-start", paddingTop: 24, gap: 16, zIndex: 5 }}>

          {/* Knock Totals */}
          <div style={{ display: "flex", gap: 60, alignItems: "center", marginBottom: 8 }}>
            <div style={{ textAlign: "center" }}>
              <div style={{ fontSize: 11, fontWeight: 700, textTransform: "uppercase", letterSpacing: 2, color: "#06a8f9" }}>YOUR KNOCK</div>
              <div style={{ fontSize: 48, fontWeight: 700, color: "white", textShadow: "0 0 20px rgba(6,168,249,0.5)", fontVariantNumeric: "tabular-nums" }}>{totalPlayerKnock}</div>
            </div>
            <div style={{ fontSize: 24, fontWeight: 700, color: "rgba(255,255,255,0.2)" }}>—</div>
            <div style={{ textAlign: "center" }}>
              <div style={{ fontSize: 11, fontWeight: 700, textTransform: "uppercase", letterSpacing: 2, color: opponent?.color || "#f906a8" }}>OPP KNOCK</div>
              <div style={{ fontSize: 48, fontWeight: 700, color: "white", textShadow: `0 0 20px ${opponent?.color || "#f906a8"}80`, fontVariantNumeric: "tabular-nums" }}>{totalOpponentKnock}</div>
            </div>
          </div>

        </div>

        {/* ── Slot Timeline — raised, loadout-style panel ────── */}

        {/* Panel — matches loadout bottom deck panel exactly */}
        <div style={{
          position: "absolute",
          left: 100, top: isShortLandscape ? 542 : 565,
          width: 1240, height: isShortLandscape ? 198 : 215,
          backgroundColor: "rgba(15, 25, 40, 0.92)",
          border: "2px solid rgba(90, 191, 230, 0.4)",
          borderRadius: 10,
          backdropFilter: "blur(16px)",
          boxShadow: "0 4px 40px rgba(0,0,0,0.7), inset 0 1px 0 rgba(90,191,230,0.2)",
          display: "flex", flexDirection: "column", alignItems: "center",
          zIndex: 10,
        }}>

          {/* Badge label — identical to loadout "DECK LOADOUT" badge */}
          <div style={{
            position: "absolute", top: -14, left: "50%", transform: "translateX(-50%)",
            backgroundColor: "#0f1a2e",
            border: "2px solid #5abfe6",
            borderRadius: 6,
            padding: "4px 24px",
            boxShadow: "0 0 12px rgba(90, 191, 230, 0.5)",
          }}>
            <span style={{
              fontSize: 14, fontWeight: 800, textTransform: "uppercase",
              letterSpacing: 3, color: "#5abfe6",
              textShadow: "0 0 8px rgba(90,191,230,0.6)",
            }}>SLOT TIMELINE</span>
          </div>

          {/* Slot cards row */}
          <div style={{ display: "flex", gap: 20, alignItems: "flex-start", marginTop: 28 }}>
            {[0, 1, 2, 3, 4].map((i) => {
              const revealed = i < revealedSlots;
              const pCard = playerCards[i];
              const oCard = opponentOrder[i];
              const result = slotResults[i];
              const isActive = i === revealedSlots && !showResult;
              const playerAttunedHere = !!pCard && activeAttunedCardIds.includes(pCard.id);

              const slotBorderColor = revealed
                ? (result?.winner === "player" ? "#4ade80" : result?.winner === "opponent" ? "#ef4444" : "#fbbf24")
                : "rgba(90,191,230,0.2)";

              return (
                <div key={i} style={{
                  display: "flex", flexDirection: "column", alignItems: "center", gap: 5,
                  opacity: revealed ? 1 : isActive ? 1 : 0.3,
                  transition: "opacity 0.3s ease, border-color 0.3s ease",
                }}>
                  {/* Slot label */}
                  <span style={{
                    fontSize: 9, fontWeight: 800, textTransform: "uppercase", letterSpacing: 2,
                    color: revealed
                      ? (result?.winner === "player" ? "#06a8f9" : result?.winner === "opponent" ? (opponent?.color || "#f906a8") : "#fbbf24")
                      : "rgba(90,191,230,0.5)",
                    textShadow: revealed ? "0 0 8px currentColor" : "none",
                  }}>
                    SLOT {i + 1}
                  </span>

                  {/* Card pair */}
                  <div style={{ display: "flex", gap: 3 }}>
                    {/* Player mini card */}
                    <div style={{
                      width: 56, height: 76, borderRadius: 5, position: "relative", overflow: "hidden",
                      backgroundColor: "rgba(0,0,0,0.4)",
                      border: `2px solid ${revealed && result ? slotBorderColor : "rgba(90,191,230,0.15)"}`,
                      boxShadow: revealed && result
                        ? `0 0 10px ${slotBorderColor}40, inset 0 0 6px rgba(90,191,230,0.1)`
                        : "inset 0 0 8px rgba(0,0,0,0.4)",
                      transition: "all 0.3s cubic-bezier(0.175, 0.885, 0.32, 1.275)",
                    }}>
                      {revealed && pCard ? (
                        <>
                          <MiniPayImage src={pCard.image} alt={pCard.name} minipayWidth={160} minipayQuality={50} style={{ position: "absolute", width: "100%", height: "100%", objectFit: "cover" }} />
                          {playerAttunedHere && (
                            <div style={{ position: "absolute", top: 4, left: 4, padding: "2px 6px", borderRadius: 999, border: "1px solid rgba(251,191,36,0.45)", background: "rgba(251,191,36,0.18)", boxShadow: "0 0 10px rgba(251,191,36,0.16)" }}>
                              <span style={{ fontSize: 7, fontWeight: 800, color: "#fbbf24", letterSpacing: 0.8, textTransform: "uppercase" }}>Attuned</span>
                            </div>
                          )}
                        </>
                      ) : (
                        <div style={{ position: "relative" }}>
                          <span className="material-icons" style={{ fontSize: 14, color: "rgba(90,191,230,0.15)" }}>help_outline</span>
                        </div>
                      )}
                    </div>
                    {/* Opponent mini card */}
                    <div style={{
                      width: 56, height: 76, borderRadius: 5, position: "relative", overflow: "hidden",
                      backgroundColor: "rgba(0,0,0,0.4)",
                      border: `2px solid ${revealed && result ? slotBorderColor : "rgba(90,191,230,0.15)"}`,
                      boxShadow: revealed && result
                        ? `0 0 10px ${slotBorderColor}40, inset 0 0 6px rgba(90,191,230,0.1)`
                        : "inset 0 0 8px rgba(0,0,0,0.4)",
                      transition: "all 0.3s cubic-bezier(0.175, 0.885, 0.32, 1.275)",
                    }}>
                      {revealed && oCard ? (
                        <MiniPayImage src={oCard.image} alt={oCard.name} minipayWidth={160} minipayQuality={50} style={{ position: "absolute", width: "100%", height: "100%", objectFit: "cover" }} />
                      ) : (
                        <div style={{ position: "relative" }}>
                          <span className="material-icons" style={{ fontSize: 14, color: "rgba(90,191,230,0.15)" }}>help_outline</span>
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Result badge */}
                  {revealed && result ? (
                    <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 4 }}>
                      {result.playerAttunementBoosted && (
                        <span style={{ fontSize: 8, fontWeight: 800, padding: "2px 6px", borderRadius: 999, background: "rgba(251,191,36,0.18)", border: "1px solid rgba(251,191,36,0.38)", color: "#fbbf24", textTransform: "uppercase", letterSpacing: 1 }}>
                          Attuned Surge
                        </span>
                      )}
                      <span style={{
                        fontSize: 9, fontWeight: 800, padding: "2px 7px", borderRadius: 4,
                        backgroundColor: result.winner === "player" ? "rgba(6,168,249,0.2)" : result.winner === "opponent" ? "rgba(249,6,168,0.2)" : "rgba(255,215,0,0.15)",
                        border: `1px solid ${result.winner === "player" ? "rgba(6,168,249,0.4)" : result.winner === "opponent" ? "rgba(249,6,168,0.4)" : "rgba(255,215,0,0.3)"}`,
                        color: result.winner === "player" ? "#06a8f9" : result.winner === "opponent" ? (opponent?.color || "#f906a8") : "#fbbf24",
                        textTransform: "uppercase", letterSpacing: 1,
                      }}>
                        {result.winner === "player" ? `+${result.playerKnock}` : result.winner === "opponent" ? `-${result.opponentKnock}` : "DRAW"}
                      </span>
                    </div>
                  ) : (
                    <span style={{ fontSize: 9, fontWeight: 700, color: "rgba(90,191,230,0.2)", letterSpacing: 1 }}>—</span>
                  )}
                </div>
              );
            })}
          </div>

          {/* Action buttons — styled like loadout Lock Sequence */}
          <div style={{ display: "flex", gap: 12, marginTop: 10 }}>
            {!showResult && revealedSlots < 5 && (
              <>
                <button
                  onClick={!isAnimating ? revealNextSlot : undefined}
                  className="ko-btn ko-btn-primary"
                  style={{
                    padding: isCompactPhone ? "12px 34px" : "9px 28px",
                    cursor: isAnimating ? "wait" : "pointer",
                    opacity: isAnimating ? 0.5 : 1,
                  }}
                >
                  <span className="ko-btn-text" style={{ fontSize: isCompactPhone ? 15 : 13, fontWeight: 800, textTransform: "uppercase", letterSpacing: 3, color: "#fff" }}>REVEAL SLOT</span>
                  <span className="material-icons ko-btn-icon" style={{ fontSize: isCompactPhone ? 20 : 16, color: "#fff" }}>play_arrow</span>
                </button>
                <button
                  onClick={autoReveal}
                  className="ko-btn ko-btn-secondary"
                  style={{ padding: isCompactPhone ? "12px 28px" : "9px 24px" }}
                >
                  <span className="ko-btn-text" style={{ fontSize: isCompactPhone ? 14 : 12, fontWeight: 700, textTransform: "uppercase", letterSpacing: 2, color: "rgba(255,255,255,0.9)" }}>AUTO REVEAL</span>
                  <span className="material-icons ko-btn-icon" style={{ fontSize: isCompactPhone ? 18 : 15, color: "rgba(255,255,255,0.9)" }}>double_arrow</span>
                </button>
              </>
            )}
          </div>
        </div>

        {/* ── Round Result Screen ──────────────────────────────────────────────── */}
        {showResult && currentRoundResult && !isMatchEnd && (() => {
          const won = roundWinner === "player";
          const accentColor = won ? "#06a8f9" : roundWinner === "opponent" ? (opponent?.color || "#f906a8") : "#fbbf24";
          const accentGlow  = won ? "rgba(6,168,249,0.5)" : roundWinner === "opponent" ? `${opponent?.color || "#f906a8"}80` : "rgba(251,191,36,0.4)";
          return (
            <div style={{ position: "absolute", inset: 0, zIndex: 100, display: "flex", alignItems: "center", justifyContent: "center" }}>
              <div style={{ position: "absolute", inset: 0, backgroundColor: "#050510", zIndex: -3 }} />
              <div style={{ position: "absolute", inset: 0, zIndex: -2 }}>
                <MiniPayImage
                  src={BG_MAIN}
                  alt=""
                  minipayWidth={1280}
                  minipayQuality={56}
                  priority
                  style={{ position: "absolute", inset: 0, width: "100%", height: "100%", objectFit: "cover", filter: "saturate(0.82) brightness(0.52)" }}
                />
                <div style={{ position: "absolute", inset: 0, background: "linear-gradient(180deg, rgba(2,6,23,0.76) 0%, rgba(2,6,23,0.45) 45%, rgba(2,6,23,0.86) 100%)" }} />
              </div>

              <div style={{ position: "relative", width: 540 }}>
                {/* Corner accents */}
                {[
                  { top: -12, left: -12, borderLeft: `1.5px solid ${accentColor}`, borderTop: `1.5px solid ${accentColor}` },
                  { top: -12, right: -12, borderRight: `1.5px solid ${accentColor}`, borderTop: `1.5px solid ${accentColor}` },
                  { bottom: -12, left: -12, borderLeft: `1.5px solid ${accentColor}`, borderBottom: `1.5px solid ${accentColor}` },
                  { bottom: -12, right: -12, borderRight: `1.5px solid ${accentColor}`, borderBottom: `1.5px solid ${accentColor}` },
                ].map((s, i) => (
                  <div key={i} style={{ position: "absolute", width: 36, height: 36, ...s }} />
                ))}

                {/* Glass panel */}
                <div style={{
                  backgroundColor: "rgba(15, 23, 42, 0.4)",
                  border: `2.4px solid ${accentColor}`,
                  borderRadius: 6,
                  backdropFilter: "blur(4.5px)",
                  padding: "48px 48px 40px",
                  position: "relative",
                  overflow: "hidden",
                  boxShadow: `0 0 40px ${accentGlow}`,
                }}>
                  {/* Scanline */}
                  <div style={{ position: "absolute", top: -2, left: -2, right: -2, height: 1.5, backgroundColor: accentColor }} />

                  {/* Fighter portraits */}
                  <div style={{ display: "flex", alignItems: "flex-end", justifyContent: "space-between", marginBottom: 24, gap: 8 }}>
                    <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 6 }}>
                      <div style={{
                        width: 72, height: 96, borderRadius: 4, overflow: "hidden",
                        border: `2px solid ${won ? "#4ade80" : "#ef4444"}`,
                        boxShadow: `0 0 16px ${won ? "rgba(74,222,128,0.4)" : "rgba(239,68,68,0.3)"}`,
                        opacity: won ? 1 : 0.55,
                      }}>
                        <MiniPayImage src={player?.standingArt} alt={player?.name} minipayWidth={240} minipayQuality={54} style={{ width: "100%", height: "100%", objectFit: "cover", objectPosition: "top" }} />
                      </div>
                      <span style={{ fontSize: 9, fontWeight: 700, letterSpacing: 2, color: "#06a8f9", textTransform: "uppercase" }}>{player?.name}</span>
                    </div>

                    <div style={{ textAlign: "center", flex: 1 }}>
                      <p style={{ fontSize: 11, fontWeight: 700, letterSpacing: 4, color: "#6b7280", textTransform: "uppercase", marginBottom: 8 }}>
                        Round {roundNumber}
                      </p>
                      <h2 style={{ fontSize: 46, fontWeight: 800, color: accentColor, textTransform: "uppercase", letterSpacing: -1, margin: 0, lineHeight: "46px", textShadow: `0 0 30px ${accentGlow}` }}>
                        {won ? "VICTORY" : roundWinner === "opponent" ? "DEFEAT" : "DRAW"}
                      </h2>
                      <p style={{ fontSize: 12, color: "#94a3b8", marginTop: 8 }}>
                        {won ? "You won this round" : roundWinner === "opponent" ? `${opponent?.name ?? "Opponent"} wins this round` : "This round is a draw"}
                      </p>
                    </div>

                    <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 6 }}>
                      <div style={{
                        width: 72, height: 96, borderRadius: 4, overflow: "hidden",
                        border: `2px solid ${roundWinner === "opponent" ? "#4ade80" : "#ef4444"}`,
                        boxShadow: `0 0 16px ${roundWinner === "opponent" ? "rgba(74,222,128,0.4)" : "rgba(239,68,68,0.3)"}`,
                        opacity: roundWinner === "opponent" ? 1 : 0.55,
                      }}>
                        <MiniPayImage src={opponent?.standingArt} alt={opponent?.name} minipayWidth={240} minipayQuality={54} style={{ width: "100%", height: "100%", objectFit: "cover", objectPosition: "top" }} />
                      </div>
                      <span style={{ fontSize: 9, fontWeight: 700, letterSpacing: 2, color: opponent?.color ?? "#f906a8", textTransform: "uppercase" }}>{opponent?.name}</span>
                    </div>
                  </div>

                  {/* Knock scores */}
                  <div style={{ display: "flex", gap: 12, marginBottom: 20 }}>
                    <div style={{ flex: 1, backgroundColor: "rgba(17,10,24,0.5)", border: "1px solid #334155", borderRadius: 8, padding: "16px", textAlign: "center" }}>
                      <p style={{ fontSize: 9, fontWeight: 700, textTransform: "uppercase", letterSpacing: 1.5, color: "#6b7280", marginBottom: 6 }}>Your Knock</p>
                      <p style={{ fontSize: 36, fontWeight: 800, color: "white", margin: 0, lineHeight: 1 }}>{currentRoundResult.totalPlayerKnock}</p>
                    </div>
                    <div style={{ display: "flex", alignItems: "center", justifyContent: "center", width: 28 }}>
                      <span style={{ fontSize: 18, color: "#334155", fontWeight: 700 }}>—</span>
                    </div>
                    <div style={{ flex: 1, backgroundColor: "rgba(17,10,24,0.5)", border: "1px solid #334155", borderRadius: 8, padding: "16px", textAlign: "center" }}>
                      <p style={{ fontSize: 9, fontWeight: 700, textTransform: "uppercase", letterSpacing: 1.5, color: "#6b7280", marginBottom: 6 }}>Opp Knock</p>
                      <p style={{ fontSize: 36, fontWeight: 800, color: "white", margin: 0, lineHeight: 1 }}>{currentRoundResult.totalOpponentKnock}</p>
                    </div>
                  </div>

                  {/* Points + rounds tracker */}
                  <div style={{ display: "flex", gap: 12, marginBottom: 28 }}>
                    <div style={{ flex: 1, backgroundColor: "rgba(17,10,24,0.5)", border: "1px solid #334155", borderRadius: 8, padding: "14px", textAlign: "center" }}>
                      <p style={{ fontSize: 9, fontWeight: 700, textTransform: "uppercase", letterSpacing: 1.5, color: "#6b7280", marginBottom: 4 }}>Your Rounds</p>
                      <p style={{ fontSize: 24, fontWeight: 800, color: "#06a8f9", margin: 0 }}>{playerRoundsWon} / 3</p>
                    </div>
                    <div style={{ flex: 1, backgroundColor: "rgba(17,10,24,0.5)", border: "1px solid #334155", borderRadius: 8, padding: "14px", textAlign: "center" }}>
                      <p style={{ fontSize: 9, fontWeight: 700, textTransform: "uppercase", letterSpacing: 1.5, color: "#6b7280", marginBottom: 4 }}>Opp Rounds</p>
                      <p style={{ fontSize: 24, fontWeight: 800, color: opponent?.color || "#f906a8", margin: 0 }}>{opponentRoundsWon} / 3</p>
                    </div>
                    {pointsThisRound > 0 && (
                      <div style={{ flex: 1, backgroundColor: "rgba(251,191,36,0.08)", border: "1px solid rgba(251,191,36,0.25)", borderRadius: 8, padding: "14px", textAlign: "center" }}>
                        <p style={{ fontSize: 9, fontWeight: 700, textTransform: "uppercase", letterSpacing: 1.5, color: "#fbbf24", marginBottom: 4 }}>Points</p>
                        <p style={{ fontSize: 24, fontWeight: 800, color: "#fbbf24", margin: 0 }}>+{pointsThisRound}</p>
                      </div>
                    )}
                  </div>

                  {/* Next round button */}
                  <button onClick={handleNextRound} className="ko-btn ko-btn-primary" style={{ width: "100%", padding: "15px 0" }}>
                    <span className="material-icons ko-btn-icon" style={{ fontSize: 18 }}>arrow_forward</span>
                    <span className="ko-btn-text" style={{ fontSize: 15, fontWeight: 700, textTransform: "uppercase", letterSpacing: 6, color: "#fff" }}>
                      Next Round
                    </span>
                    <span className="material-icons ko-btn-icon" style={{ fontSize: 18 }}>arrow_forward_ios</span>
                  </button>

                  {/* Divider + quit */}
                  <div style={{ display: "flex", alignItems: "center", gap: 16, marginTop: 20 }}>
                    <div style={{ flex: 1, height: 1, backgroundColor: "#1e293b" }} />
                    <button
                      onClick={handleQuitClick}
                      style={{ background: "none", border: "none", cursor: "pointer", fontSize: 12, color: "#6b7280", letterSpacing: 1, textTransform: "uppercase", fontFamily: "inherit" }}
                    >
                      {quitArmed ? "Press Again to Quit" : "Quit Match"}
                    </button>
                    <div style={{ flex: 1, height: 1, backgroundColor: "#1e293b" }} />
                  </div>
                </div>
              </div>
            </div>
          );
        })()}

        {/* ── Match End Screen ─────────────────────────────────────────────────── */}
        {showResult && currentRoundResult && isMatchEnd && (() => {
          const won = roundWinner === "player";
          const accentColor = won ? "#06a8f9" : (opponent?.color || "#f906a8");
          const accentGlow  = won ? "rgba(6,168,249,0.5)" : `${opponent?.color || "#f906a8"}80`;
          const winnerChar = won ? selectedCharacter : opponent;
          const finisherVideo = isMp || isMobileViewport ? null : (winnerChar?.finisherVideo ?? "/new-assets/action-solo-burst.webm");
          return (
            <div style={{ position: "absolute", inset: 0, zIndex: 100, display: "flex", alignItems: "center", justifyContent: "center" }}>
              {/* Background */}
              <div style={{ position: "absolute", inset: 0, backgroundColor: "#050510", zIndex: -1 }} />
              {/* Winner finisher video */}
              {finisherVideo && <video key={finisherVideo} autoPlay loop muted playsInline preload="metadata"
                style={{ position: "absolute", inset: 0, width: "100%", height: "100%", objectFit: "cover", opacity: 0.28, zIndex: -1, pointerEvents: "none" }}>
                <source src={finisherVideo} type="video/webm" />
              </video>}

              {/* Centered layout — matches join page exactly */}
              <div style={{ position: "relative", width: 540 }}>

                {/* Corner accents */}
                {[
                  { top: -12, left: -12, borderLeft: `1.5px solid ${accentColor}`, borderTop: `1.5px solid ${accentColor}` },
                  { top: -12, right: -12, borderRight: `1.5px solid ${accentColor}`, borderTop: `1.5px solid ${accentColor}` },
                  { bottom: -12, left: -12, borderLeft: `1.5px solid ${accentColor}`, borderBottom: `1.5px solid ${accentColor}` },
                  { bottom: -12, right: -12, borderRight: `1.5px solid ${accentColor}`, borderBottom: `1.5px solid ${accentColor}` },
                ].map((s, i) => (
                  <div key={i} style={{ position: "absolute", width: 36, height: 36, ...s }} />
                ))}

                {/* Glass panel */}
                <div style={{
                  backgroundColor: "rgba(15, 23, 42, 0.4)",
                  border: `2.4px solid ${accentColor}`,
                  borderRadius: 6,
                  backdropFilter: "blur(4.5px)",
                  padding: "48px 48px 40px",
                  position: "relative",
                  overflow: "hidden",
                  boxShadow: `0 0 40px ${accentGlow}`,
                }}>
                  {/* Scanline */}
                  <div style={{ position: "absolute", top: -2, left: -2, right: -2, height: 1.5, backgroundColor: accentColor }} />

                  {/* Fighter portraits */}
                  <div style={{ display: "flex", alignItems: "flex-end", justifyContent: "space-between", marginBottom: 24, gap: 8 }}>
                    <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 6 }}>
                      <div style={{
                        width: 80, height: 108, borderRadius: 4, overflow: "hidden",
                        border: `2px solid ${won ? "#4ade80" : "#ef4444"}`,
                        boxShadow: `0 0 20px ${won ? "rgba(74,222,128,0.5)" : "rgba(239,68,68,0.3)"}`,
                        opacity: won ? 1 : 0.45,
                      }}>
                        <MiniPayImage src={player?.standingArt} alt={player?.name} minipayWidth={240} minipayQuality={54} style={{ width: "100%", height: "100%", objectFit: "cover", objectPosition: "top" }} />
                      </div>
                      <span style={{ fontSize: 9, fontWeight: 700, letterSpacing: 2, color: "#06a8f9", textTransform: "uppercase" }}>{player?.name}</span>
                    </div>

                    <div style={{ textAlign: "center", flex: 1 }}>
                      <p style={{ fontSize: 11, fontWeight: 700, letterSpacing: 4, color: "#6b7280", textTransform: "uppercase", marginBottom: 8 }}>
                        Match Complete
                      </p>
                      <h2 style={{ fontSize: 46, fontWeight: 800, color: accentColor, textTransform: "uppercase", letterSpacing: -1, margin: 0, lineHeight: "46px", textShadow: `0 0 30px ${accentGlow}` }}>
                        {won ? "VICTORY" : roundWinner === "opponent" ? "DEFEAT" : "DRAW"}
                      </h2>
                      <p style={{ fontSize: 12, color: "#94a3b8", marginTop: 8 }}>
                        {won
                          ? `You defeated ${opponent?.name ?? "your opponent"}`
                          : `${opponent?.name ?? "Opponent"} wins this match`}
                      </p>
                    </div>

                    <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 6 }}>
                      <div style={{
                        width: 80, height: 108, borderRadius: 4, overflow: "hidden",
                        border: `2px solid ${!won ? "#4ade80" : "#ef4444"}`,
                        boxShadow: `0 0 20px ${!won ? "rgba(74,222,128,0.5)" : "rgba(239,68,68,0.3)"}`,
                        opacity: !won ? 1 : 0.45,
                      }}>
                        <MiniPayImage src={opponent?.standingArt} alt={opponent?.name} minipayWidth={240} minipayQuality={54} style={{ width: "100%", height: "100%", objectFit: "cover", objectPosition: "top" }} />
                      </div>
                      <span style={{ fontSize: 9, fontWeight: 700, letterSpacing: 2, color: opponent?.color ?? "#f906a8", textTransform: "uppercase" }}>{opponent?.name}</span>
                    </div>
                  </div>

                  {/* Stats row */}
                  <div style={{ display: "flex", gap: 12, marginBottom: 24 }}>
                    {/* Rounds */}
                    <div style={{ flex: 1, backgroundColor: "rgba(17,10,24,0.5)", border: "1px solid #334155", borderRadius: 8, padding: "16px", textAlign: "center" }}>
                      <p style={{ fontSize: 9, fontWeight: 700, textTransform: "uppercase", letterSpacing: 1.5, color: "#6b7280", marginBottom: 6 }}>Your Rounds</p>
                      <p style={{ fontSize: 32, fontWeight: 800, color: "#06a8f9", margin: 0, lineHeight: 1 }}>{playerRoundsWon}</p>
                    </div>
                    <div style={{ display: "flex", alignItems: "center", justifyContent: "center", width: 28 }}>
                      <span style={{ fontSize: 18, color: "#334155", fontWeight: 700 }}>—</span>
                    </div>
                    <div style={{ flex: 1, backgroundColor: "rgba(17,10,24,0.5)", border: "1px solid #334155", borderRadius: 8, padding: "16px", textAlign: "center" }}>
                      <p style={{ fontSize: 9, fontWeight: 700, textTransform: "uppercase", letterSpacing: 1.5, color: "#6b7280", marginBottom: 6 }}>Opp Rounds</p>
                      <p style={{ fontSize: 32, fontWeight: 800, color: opponent?.color || "#f906a8", margin: 0, lineHeight: 1 }}>{opponentRoundsWon}</p>
                    </div>
                  </div>

                  {/* Total knock */}
                  <div style={{ display: "flex", gap: 12, marginBottom: 24 }}>
                    <div style={{ flex: 1, backgroundColor: "rgba(17,10,24,0.5)", border: "1px solid #334155", borderRadius: 8, padding: "14px", textAlign: "center" }}>
                      <p style={{ fontSize: 9, fontWeight: 700, textTransform: "uppercase", letterSpacing: 1.5, color: "#6b7280", marginBottom: 4 }}>Your Knock</p>
                      <p style={{ fontSize: 26, fontWeight: 800, color: "white", margin: 0 }}>{currentRoundResult.totalPlayerKnock}</p>
                    </div>
                    <div style={{ flex: 1, backgroundColor: "rgba(17,10,24,0.5)", border: "1px solid #334155", borderRadius: 8, padding: "14px", textAlign: "center" }}>
                      <p style={{ fontSize: 9, fontWeight: 700, textTransform: "uppercase", letterSpacing: 1.5, color: "#6b7280", marginBottom: 4 }}>Opp Knock</p>
                      <p style={{ fontSize: 26, fontWeight: 800, color: "white", margin: 0 }}>{currentRoundResult.totalOpponentKnock}</p>
                    </div>
                    {pointsThisRound > 0 && (
                      <div style={{ flex: 1, backgroundColor: "rgba(251,191,36,0.08)", border: "1px solid rgba(251,191,36,0.25)", borderRadius: 8, padding: "14px", textAlign: "center" }}>
                        <p style={{ fontSize: 9, fontWeight: 700, textTransform: "uppercase", letterSpacing: 1.5, color: "#fbbf24", marginBottom: 4 }}>Points</p>
                        <p style={{ fontSize: 26, fontWeight: 800, color: "#fbbf24", margin: 0 }}>+{pointsThisRound}</p>
                      </div>
                    )}
                  </div>

                  {/* Total points */}
                  <div style={{ backgroundColor: "rgba(17,10,24,0.5)", border: `1px solid ${accentColor}40`, borderRadius: 8, padding: "14px", textAlign: "center", marginBottom: 28 }}>
                    <p style={{ fontSize: 9, fontWeight: 700, textTransform: "uppercase", letterSpacing: 2, color: "#6b7280", marginBottom: 4 }}>Total Points</p>
                    <p style={{ fontSize: 22, fontWeight: 800, color: accentColor, margin: 0, textShadow: `0 0 12px ${accentGlow}` }}>{playerPoints} PTS</p>
                  </div>

                  {/* Payout — wager matches only. */}
                  {matchMode === "wager" && wagerActive && won && (
                    <div style={{ marginBottom: 20 }}>
                      <div style={{ padding: "12px 14px", background: isGDollar ? "rgba(0,197,142,0.08)" : "rgba(86,164,203,0.08)", border: `1px solid ${isGDollar ? "rgba(0,197,142,0.35)" : "rgba(86,164,203,0.35)"}`, borderRadius: 8, display: "flex", flexDirection: "column", gap: 10 }}>
                        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
                          <span style={{ fontSize: 10, fontWeight: 700, letterSpacing: 1.5, color: isGDollar ? "#00C58E" : "#56a4cb", textTransform: "uppercase" }}>
                            Payout Timeline
                          </span>
                          {payoutTxHash && (
                            <a
                              href={`https://celoscan.io/tx/${payoutTxHash}`}
                              target="_blank" rel="noopener noreferrer"
                              style={{ fontSize: 10, fontWeight: 700, color: isGDollar ? "#00C58E" : "#56a4cb", textDecoration: "underline", letterSpacing: 0.4 }}
                            >
                              View on Celoscan ↗
                            </a>
                          )}
                        </div>
                        <div style={{ display: "grid", gridTemplateColumns: "1fr auto 1fr auto 1fr", alignItems: "center", gap: 6 }}>
                          {payoutSteps.map((step, idx) => (
                            <div key={step.key} style={{ display: "contents" }}>
                              <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                                <div style={{
                                  width: 9, height: 9, borderRadius: "50%",
                                  background: step.done ? (isGDollar ? "#00C58E" : "#56a4cb") : "rgba(100,116,139,0.45)",
                                  boxShadow: step.done ? `0 0 8px ${isGDollar ? "#00C58E" : "#56a4cb"}` : "none",
                                  animation: payoutState === "loading" && step.key === "submitted" ? "pulse 1.2s ease-in-out infinite" : "none",
                                }} />
                                <span style={{ fontSize: 10, color: step.done ? "#e2e8f0" : "#64748b", fontWeight: 600 }}>{step.label}</span>
                              </div>
                              {idx < payoutSteps.length - 1 && (
                                <div style={{ width: 16, height: 1, background: "rgba(100,116,139,0.5)" }} />
                              )}
                            </div>
                          ))}
                        </div>
                        <span style={{ fontSize: 11, color: "#94a3b8", lineHeight: 1.45 }}>
                          {payoutState === "done"
                            ? `${payoutAmountDisplay} settled to your wallet.`
                            : "Submitting payout transaction..."}
                        </span>
                      </div>
                      {payoutState === "error" && (
                        <div style={{ textAlign: "center", padding: "14px 0", display: "flex", flexDirection: "column", alignItems: "center", gap: 8 }}>
                          <span style={{ fontSize: 12, color: "#f87171" }}>Payout failed — please try again.</span>
                          <button
                            onClick={() => { payoutFiredRef.current = false; setPayoutState("idle"); void handleClaimPayout(); }}
                            style={{ background: "rgba(248,113,113,0.15)", border: "1px solid rgba(248,113,113,0.4)", borderRadius: 6, padding: "6px 16px", color: "#f87171", fontSize: 11, fontWeight: 700, cursor: "pointer", letterSpacing: 1 }}
                          >
                            RETRY PAYOUT
                          </button>
                          <span style={{ fontSize: 10, color: "#475569" }}>Match ID: {matchId}</span>
                        </div>
                      )}
                    </div>
                  )}

                  {/* Round breakdown toggle */}
                  <div style={{ marginBottom: 14 }}>
                    <button
                      onClick={() => setShowBreakdown((v) => !v)}
                      style={{ width: "100%", background: "none", border: "1px solid rgba(255,255,255,0.08)", borderRadius: 6, padding: "8px 14px", cursor: "pointer", fontFamily: "inherit", display: "flex", alignItems: "center", justifyContent: "space-between" }}
                    >
                      <span style={{ fontSize: 10, fontWeight: 700, letterSpacing: 2, color: "#475569", textTransform: "uppercase" }}>Round Breakdown</span>
                      <span className="material-icons" style={{ fontSize: 14, color: "#475569" }}>{showBreakdown ? "expand_less" : "expand_more"}</span>
                    </button>
                    {showBreakdown && (
                      <div style={{ marginTop: 6, border: "1px solid rgba(255,255,255,0.06)", borderRadius: 6, overflow: "hidden" }}>
                        {currentRoundResult.slots.map((s, i) => (
                          <div
                            key={i}
                            style={{
                              display: "grid", gridTemplateColumns: "16px 1fr 28px 1fr 44px",
                              alignItems: "center", gap: 0,
                              padding: "6px 8px",
                              borderBottom: i < 4 ? "1px solid rgba(255,255,255,0.04)" : "none",
                              backgroundColor: s.winner === "player" ? "rgba(6,168,249,0.05)" : s.winner === "opponent" ? "rgba(249,6,168,0.05)" : "transparent",
                            }}
                          >
                            <span style={{ fontSize: 8, fontWeight: 700, color: "#334155" }}>{i + 1}</span>
                            {/* Player card thumbnail */}
                            <div style={{ display: "flex", alignItems: "center", gap: 5 }}>
                              <div style={{
                                width: 36, height: 50, borderRadius: 3, overflow: "hidden", flexShrink: 0,
                                border: `1.5px solid ${s.winner === "player" ? "#4ade80" : "#334155"}`,
                                boxShadow: s.winner === "player" ? "0 0 6px rgba(74,222,128,0.4)" : "none",
                              }}>
                                <MiniPayImage src={s.playerCard.image} alt={s.playerCard.name} minipayWidth={120} minipayQuality={48} style={{ width: "100%", height: "100%", objectFit: "cover" }} />
                              </div>
                              <span style={{ fontSize: 8, fontWeight: 600, color: s.winner === "player" ? "#b9e7f4" : "#475569", lineHeight: 1.2, wordBreak: "break-word" }}>{s.playerCard.name}</span>
                            </div>
                            {/* Arrow */}
                            <span style={{ fontSize: 11, textAlign: "center", color: s.winner === "player" ? "#4ade80" : s.winner === "opponent" ? "#f87171" : "#6b7280", fontWeight: 700 }}>
                              {s.winner === "player" ? "▶" : s.winner === "opponent" ? "◀" : "="}
                            </span>
                            {/* Opponent card thumbnail */}
                            <div style={{ display: "flex", alignItems: "center", gap: 5, justifyContent: "flex-end" }}>
                              <span style={{ fontSize: 8, fontWeight: 600, color: s.winner === "opponent" ? "#f87171" : "#475569", textAlign: "right", lineHeight: 1.2, wordBreak: "break-word" }}>{s.opponentCard.name}</span>
                              <div style={{
                                width: 36, height: 50, borderRadius: 3, overflow: "hidden", flexShrink: 0,
                                border: `1.5px solid ${s.winner === "opponent" ? "#f87171" : "#334155"}`,
                                boxShadow: s.winner === "opponent" ? "0 0 6px rgba(248,113,113,0.4)" : "none",
                              }}>
                                <MiniPayImage src={s.opponentCard.image} alt={s.opponentCard.name} minipayWidth={120} minipayQuality={48} style={{ width: "100%", height: "100%", objectFit: "cover" }} />
                              </div>
                            </div>
                            {/* KNK score */}
                            <span style={{ fontSize: 8, fontWeight: 700, textAlign: "right", color: "#475569", paddingLeft: 4 }}>{s.playerKnock}–{s.opponentKnock}</span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* Win streak banner */}
                  {won && winStreak >= 2 && (
                    <div style={{ marginBottom: 16, padding: "10px 16px", borderRadius: 6, background: winStreak >= 5 ? "rgba(251,191,36,0.12)" : "rgba(234,88,12,0.1)", border: `1px solid ${winStreak >= 5 ? "rgba(251,191,36,0.4)" : "rgba(234,88,12,0.4)"}`, display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                        <span style={{ fontSize: 18 }}>🔥</span>
                        <span style={{ fontSize: 13, fontWeight: 800, color: winStreak >= 5 ? "#fbbf24" : "#fb923c", letterSpacing: 1, textTransform: "uppercase" }}>
                          {winStreak} WIN STREAK
                        </span>
                      </div>
                      <span style={{ fontSize: 12, fontWeight: 700, color: winStreak >= 5 ? "#fbbf24" : "#fb923c", letterSpacing: 0.5 }}>
                        {winStreak >= 5 ? "2× BONUS" : "1.5× BONUS"} ACTIVE
                      </span>
                    </div>
                  )}

                  {/* Daily bounty allowance spent. The win still scored on the
                      career leaderboard, but the bounty total did not move — and
                      without saying so the player just watches the number refuse
                      to change and assumes it is broken. */}
                  {/* Nothing to explain while the prize is paused: the notice
                      exists only to account for a bounty total that refused to
                      move, and there is no bounty total at stake right now. */}
                  {won && bountyCapReached && !bountyPausedOn() && (
                    <div style={{ marginBottom: 14, padding: "10px 14px", background: "rgba(251,191,36,0.07)", border: "1px solid rgba(251,191,36,0.3)", borderRadius: 6 }}>
                      <div style={{ display: "flex", alignItems: "center", gap: 6, marginBottom: 4 }}>
                        <span style={{ fontSize: 13 }}>⏳</span>
                        <span style={{ fontSize: 10, fontWeight: 800, color: "#fbbf24", letterSpacing: 1.5, textTransform: "uppercase" }}>
                          Didn&apos;t beat your top {bountyWinsPerDay(bountyDayUTC())}
                        </span>
                      </div>
                      <p style={{ margin: 0, fontSize: 11, lineHeight: 1.6, color: "#cbd5e1" }}>
                        Your <strong style={{ color: "#e2e8f0" }}>best {bountyWinsPerDay(bountyDayUTC())} House wins</strong> each day count toward the bounty, and this one
                        didn&apos;t beat any of them. It still counts toward your total points and the leaderboard. Resets 00:00 UTC.
                        <br />
                        <span style={{ color: "#fbbf24", fontWeight: 700 }}>Win on a harder tier and it replaces a weaker one:</span> Hard pays 2× per win, Boss fights always count.
                      </p>
                    </div>
                  )}

                  {/* Upper Chamber progress */}
                  {upperChamberActive && (
                    <div style={{ marginBottom: 14, padding: "8px 14px", background: "rgba(0,197,142,0.06)", border: "1px solid rgba(0,197,142,0.25)", borderRadius: 6, display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                      <span style={{ fontSize: 10, fontWeight: 800, color: "#00C58E", letterSpacing: 2, textTransform: "uppercase" }}>UPPER CHAMBER</span>
                      <div style={{ display: "flex", gap: 4 }}>
                        {[0,1,2,3,4].map((i) => (
                          <div key={i} style={{ width: 14, height: 14, borderRadius: 2, background: i < upperChamberRound ? "#00C58E" : i === upperChamberRound ? (won ? "#00C58E" : "rgba(0,197,142,0.3)") : "rgba(255,255,255,0.06)", border: `1px solid ${i <= upperChamberRound ? "#00C58E" : "rgba(255,255,255,0.1)"}` }} />
                        ))}
                      </div>
                      <span style={{ fontSize: 10, fontWeight: 700, color: "rgba(0,197,142,0.7)", letterSpacing: 0.5 }}>
                        {upperChamberRound >= 4 && won ? "COMPLETE!" : `FIGHT ${upperChamberRound + 1}/5`}
                      </span>
                    </div>
                  )}

                  {/* Action buttons */}
                  <div style={{ display: "flex", gap: isCompactPhone ? 12 : 10, marginBottom: 0 }}>
                    {/* Rematch — ranked/tournament restart in their create flow, solo goes straight to loadout */}
                    <button
                      onClick={() => {
                        if (matchMode === "ranked" || matchMode === "tournament") {
                          resetMatch();
                          router.push(matchMode === "ranked" ? "/create?mode=ranked" : "/create?mode=tourney");
                        } else {
                          recordVsHouseMatch(address, isMp, aiDifficulty);
                          // Replaying a chamber fight is the retry the reward
                          // tier hinges on. Marked here rather than on the loss
                          // itself, because a player who walks away instead of
                          // rematching has not retried anything.
                          if (upperChamberActive) markUpperChamberRetried();
                          rematch();
                          router.push("/loadout");
                        }
                      }}
                      style={{ flex: 2, height: isCompactPhone ? 60 : 52, background: "linear-gradient(135deg, rgba(251,191,36,0.15), rgba(251,191,36,0.05))", border: "1.5px solid #fbbf24", borderRadius: 6, cursor: "pointer", fontFamily: "inherit", fontWeight: 800, fontSize: isCompactPhone ? 15 : 14, letterSpacing: 2, color: "#fbbf24", textTransform: "uppercase", clipPath: "polygon(0 0, 100% 0, 100% calc(100% - 7px), calc(100% - 7px) 100%, 0 100%)", boxShadow: "0 0 18px rgba(251,191,36,0.2)" }}
                    >
                      🔄 REMATCH
                    </button>
                    {/* Play Again — new character */}
                    <button
                      onClick={() => { recordVsHouseMatch(address, isMp, aiDifficulty); resetMatch(); router.push("/select-character"); }}
                      style={{ flex: 2, height: isCompactPhone ? 60 : 52, background: "linear-gradient(135deg, #1a3a52, #0f2233)", border: "1.5px solid #56a4cb", borderRadius: 6, cursor: "pointer", fontFamily: "inherit", fontWeight: 800, fontSize: isCompactPhone ? 13 : 12, letterSpacing: 1.5, color: "#b9e7f4", textTransform: "uppercase", clipPath: "polygon(0 0, 100% 0, 100% calc(100% - 7px), calc(100% - 7px) 100%, 0 100%)" }}
                    >
                      NEW MATCH
                    </button>
                    {/* Next Opponent — win only */}
                    {won && (
                      <button
                        onClick={handleNextOpponent}
                        style={{
                          flex: 2, height: isCompactPhone ? 60 : 52,
                          background: upperChamberActive && upperChamberRound >= 4
                            ? "linear-gradient(135deg, rgba(251,191,36,0.2), rgba(251,191,36,0.05))"
                            : "linear-gradient(135deg, rgba(74,222,128,0.15), rgba(74,222,128,0.05))",
                          border: upperChamberActive && upperChamberRound >= 4
                            ? "1.5px solid #fbbf24"
                            : "1.5px solid #4ade80",
                          borderRadius: 6, cursor: "pointer", fontFamily: "inherit",
                          fontWeight: 800, fontSize: isCompactPhone ? 12 : 11, letterSpacing: 1.2,
                          color: upperChamberActive && upperChamberRound >= 4 ? "#fbbf24" : "#4ade80",
                          textTransform: "uppercase",
                        }}
                      >
                        {upperChamberActive
                          ? upperChamberRound >= 4
                            ? (claimingHouseWinner
                                ? "VERIFYING..."
                                : houseWinnerReward
                                  ? "SHOW WINNER CODE ★"
                                  // A rematched run still pays, just less and
                                  // without the reward — promising 5,000 here
                                  // and then refusing is the whole bug.
                                  : `CLAIM ${(upperChamberRetried ? HOUSE_BOSS_POINTS_RETRIED : HOUSE_BOSS_POINTS_CLEAN).toLocaleString()} PTS ★`)
                            : `FIGHT ${upperChamberRound + 2}/5 ▶`
                          : "NEXT ▶"}
                      </button>
                    )}
                    {/* Share card */}
                    <button
                      onClick={() => setShowShareCard(true)}
                      style={{ width: isCompactPhone ? 60 : 52, height: isCompactPhone ? 60 : 52, flexShrink: 0, background: "rgba(0,0,0,0.3)", border: "1px solid rgba(255,255,255,0.15)", borderRadius: 6, cursor: "pointer", display: "flex", alignItems: "center", justifyContent: "center" }}
                      title="Share result card"
                    >
                      <span className="material-icons" style={{ fontSize: isCompactPhone ? 24 : 20, color: "#e2e8f0" }}>share</span>
                    </button>
                    {/* Return to Menu — secondary */}
                    <button onClick={handleBackToMenu} style={{ width: isCompactPhone ? 60 : 52, height: isCompactPhone ? 60 : 52, flexShrink: 0, background: "rgba(255,255,255,0.03)", border: "1px solid rgba(255,255,255,0.12)", borderRadius: 6, cursor: "pointer", fontFamily: "inherit", fontWeight: 700, fontSize: isCompactPhone ? 12 : 11, letterSpacing: 1, color: "#6b7280", textTransform: "uppercase" }}>
                      MENU
                    </button>
                  </div>
                  {houseWinnerError && (
                    <div style={{ marginTop: 12, fontSize: 11, color: "#fca5a5", textAlign: "center" }}>
                      {houseWinnerError}
                    </div>
                  )}
                  {houseWinnerPending && !houseWinnerError && (
                    <div style={{ marginTop: 12, fontSize: 11, color: "#4ade80", textAlign: "center", lineHeight: 1.5 }}>
                      {houseWinnerPending}
                    </div>
                  )}
                </div>
              </div>
            </div>
          );
        })()}
        {/* ── Share Card Modal ── */}
        {showShareCard && selectedCharacter && opponent && (
          <ShareCard
            won={roundWinner === "player"}
            playerChar={selectedCharacter}
            opponentChar={opponent}
            playerRounds={playerRoundsWon}
            opponentRounds={opponentRoundsWon}
            onClose={() => setShowShareCard(false)}
          />
        )}
        {houseWinnerReward && houseWinnerModalOpen && (
          <HouseWinnerModal
            rewardCode={houseWinnerReward.rewardCode}
            rewardUsd={houseWinnerReward.rewardUsd}
            isMiniPay={isMp}
            onClose={() => {
              setHouseWinnerModalOpen(false);
            }}
          />
        )}

        {/* ── Next Fight Story Reveal ── */}
        {showNextFightReveal && nextFightRevealData && (
          <NextFightReveal
            defeatedId={nextFightRevealData.defeatedId}
            nextName={nextFightRevealData.nextName}
            onComplete={() => {
              setShowNextFightReveal(false);
              setNextFightRevealData(null);
              advanceUpperChamber(pendingNextRoundRef.current);
              setRevealedSlots(0);
              setSlotResults([]);
              setShowResult(false);
              setTotalPlayerKnock(0);
              setTotalOpponentKnock(0);
              setPlayerStreak(0);
              setOpponentStreak(0);
              setCritBanner(null);
              setComboBanner(null);
              setShowBreakdown(false);
              setShowShareCard(false);
              setPayoutState("idle");
              setPayoutTxHash(null);
              setMatchLoading(true);
              setTimeout(() => router.push("/loadout"), matchLoadingDurationMs);
            }}
          />
        )}

        {/* ── Clash Cinematic Overlay ── */}
        {clashAnim && (
          <ClashCinematic
            result={clashAnim.result}
            opponentColor={opponent?.color || "#f906a8"}
            fadeOut={clashAnim.fadeOut}
            arenaBackground={BG_MAIN}
            playerCharacter={player}
            opponentCharacter={opponent}
          />
        )}
        {/* Game stuck recovery overlay */}
        {gameStuck && (
          <div style={{ position: "absolute", inset: 0, background: "rgba(0,0,0,0.85)", backdropFilter: "blur(8px)", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 20, zIndex: 200 }}>
            <div style={{ fontSize: 36 }}>⚠️</div>
            <div style={{ fontSize: 20, fontWeight: 800, color: "#f1f5f9", letterSpacing: "-0.5px" }}>Game seems stuck</div>
            <div style={{ fontSize: 13, color: "#64748b", textAlign: "center", maxWidth: 320 }}>
              No activity detected for 90 seconds. You can resume or return to menu.
            </div>
            <div style={{ display: "flex", gap: 12 }}>
              <button
                onClick={() => setGameStuck(false)}
                style={{ background: "rgba(86,164,203,0.15)", border: "1px solid rgba(86,164,203,0.4)", borderRadius: 8, padding: "12px 24px", color: "#56a4cb", fontSize: 13, fontWeight: 700, cursor: "pointer", letterSpacing: 1 }}
              >
                RESUME
              </button>
              <button
                onClick={handleBackToMenu}
                style={{ background: "rgba(248,113,113,0.12)", border: "1px solid rgba(248,113,113,0.3)", borderRadius: 8, padding: "12px 24px", color: "#f87171", fontSize: 13, fontWeight: 700, cursor: "pointer", letterSpacing: 1 }}
              >
                BACK TO MENU
              </button>
            </div>
          </div>
        )}

        {/* Achievement unlock toast */}
        {achievementToast && (
          <div
            key={achievementToast.id}
            style={{
              position: "absolute", bottom: 100, left: "50%", transform: "translateX(-50%)",
              background: "linear-gradient(135deg, rgba(15,23,42,0.97), rgba(86,164,203,0.18))",
              border: "1.5px solid rgba(86,164,203,0.5)",
              borderRadius: 10, padding: "14px 24px",
              display: "flex", alignItems: "center", gap: 14,
              boxShadow: "0 0 30px rgba(86,164,203,0.3)",
              zIndex: 300, minWidth: 280,
              animation: "achieveIn 0.4s cubic-bezier(0.34,1.56,0.64,1)",
            }}
            onAnimationEnd={() => {
              // Auto-dismiss after 2.8s then show next queued toast
              setTimeout(() => {
                setAchievementToast(null);
                if (achievementQueueRef.current.length > 0) {
                  setTimeout(() => {
                    setAchievementToast(achievementQueueRef.current[0]);
                    achievementQueueRef.current = achievementQueueRef.current.slice(1);
                  }, 300);
                }
              }, 2800);
            }}
          >
            <div style={{ fontSize: 30, lineHeight: 1 }}>{achievementToast.icon}</div>
            <div>
              <div style={{ fontSize: 9, fontWeight: 700, letterSpacing: 2.5, color: "#56a4cb", textTransform: "uppercase", marginBottom: 2 }}>{achievementToast.label ?? "Achievement Unlocked"}</div>
              <div style={{ fontSize: 16, fontWeight: 800, color: "#f1f5f9", letterSpacing: 0.3 }}>{achievementToast.name}</div>
            </div>
            <div style={{ marginLeft: "auto", width: 24, height: 24, borderRadius: "50%", background: "rgba(74,222,128,0.15)", border: "1.5px solid rgba(74,222,128,0.5)", display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0 }}>
              <span style={{ fontSize: 12, color: "#4ade80" }}>✓</span>
            </div>
          </div>
        )}

        {/* Opponent Left Modal */}
        {opponentLeft && (
          <div style={{ position: "absolute", inset: 0, background: "rgba(0,0,0,0.85)", backdropFilter: "blur(12px)", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 24, zIndex: 1000 }}>
            <div style={{ position: "relative" }}>
              <div style={{ fontSize: 64, animation: "bounce 2s infinite" }}>👋</div>
              <div style={{ position: "absolute", bottom: 0, right: 0, fontSize: 24 }}>🚫</div>
            </div>
            <div style={{ textAlign: "center" }}>
              <h2 style={{ fontSize: 28, fontWeight: 900, color: "#fff", textTransform: "uppercase", letterSpacing: 2, marginBottom: 8 }}>Opponent has left</h2>
              <p style={{ fontSize: 14, color: "#64748b", maxWidth: 300, lineHeight: 1.6 }}>The match has been abandoned. You've been returned to safe orbit.</p>
            </div>
            <button
              onClick={handleBackToMenu}
              style={{
                background: "linear-gradient(135deg, #1e293b, #0f172a)",
                border: "1.5px solid #56a4cb",
                borderRadius: 8,
                padding: "16px 40px",
                color: "#b9e7f4",
                fontSize: 14,
                fontWeight: 800,
                letterSpacing: 3,
                cursor: "pointer",
                boxShadow: "0 0 20px rgba(86,164,203,0.3)",
                textTransform: "uppercase",
              }}
            >
              RETURN TO MENU
            </button>
          </div>
        )}


        {/* Cheat Sheet Modal */}
        {showCheatSheet && (
          <div style={{ position: "absolute", inset: 0, zIndex: 600, background: "rgba(5,5,16,0.92)", backdropFilter: "blur(8px)", display: "flex", alignItems: "center", justifyContent: "center", padding: 20 }}>
            <div style={{ background: "rgba(12,18,36,0.97)", border: "2px solid #56a4cb", borderRadius: 12, padding: "30px", maxWidth: 400, width: "100%", boxShadow: "0 0 40px rgba(86,164,203,0.3)", textAlign: "center", position: "relative" }}>
              <button 
                onClick={() => setShowCheatSheet(false)}
                style={{ position: "absolute", top: 12, right: 16, background: "none", border: "none", color: "#94a3b8", fontSize: 24, cursor: "pointer" }}
              >
                &times;
              </button>
              
              <h2 style={{ fontSize: 22, fontWeight: 900, color: "#f1f5f9", textTransform: "uppercase", letterSpacing: 1, margin: "0 0 20px" }}>
                Elements & Synergy
              </h2>

              <div style={{ display: "flex", justifyContent: "center", gap: 16, marginBottom: 24, alignItems: "center" }}>
                <div style={{ textAlign: "center", background: "rgba(248,113,113,0.1)", border: "1px solid #f87171", borderRadius: 8, padding: "10px", flex: 1 }}>
                  <div style={{ fontSize: 24, marginBottom: 4 }}>🔥</div>
                  <div style={{ fontSize: 11, fontWeight: 800, color: "#f87171" }}>FIRE</div>
                  <div style={{ fontSize: 9, color: "#9ca3af" }}>Beats Earth</div>
                </div>
                <div style={{ color: "#475569" }}>→</div>
                <div style={{ textAlign: "center", background: "rgba(74,222,128,0.1)", border: "1px solid #4ade80", borderRadius: 8, padding: "10px", flex: 1 }}>
                  <div style={{ fontSize: 24, marginBottom: 4 }}>🌿</div>
                  <div style={{ fontSize: 11, fontWeight: 800, color: "#4ade80" }}>EARTH</div>
                  <div style={{ fontSize: 9, color: "#9ca3af" }}>Beats Water</div>
                </div>
                <div style={{ color: "#475569" }}>→</div>
                <div style={{ textAlign: "center", background: "rgba(96,165,250,0.1)", border: "1px solid #60a5fa", borderRadius: 8, padding: "10px", flex: 1 }}>
                  <div style={{ fontSize: 24, marginBottom: 4 }}>💧</div>
                  <div style={{ fontSize: 11, fontWeight: 800, color: "#60a5fa" }}>WATER</div>
                  <div style={{ fontSize: 9, color: "#9ca3af" }}>Beats Fire</div>
                </div>
              </div>

              <div style={{ background: "rgba(255,255,255,0.03)", border: "1px solid rgba(255,255,255,0.1)", borderRadius: 8, padding: "16px", textAlign: "left" }}>
                <div style={{ display: "flex", gap: 12, marginBottom: 12 }}>
                  <div style={{ fontSize: 20 }}>⚔️</div>
                  <div>
                    <div style={{ fontSize: 12, fontWeight: 800, color: "#e2e8f0", marginBottom: 2 }}>SYNERGY BONUS</div>
                    <div style={{ fontSize: 10, color: "#94a3b8", lineHeight: 1.4 }}>If a card's element matches your character's element, it gains +10 Knock.</div>
                  </div>
                </div>
                <div style={{ display: "flex", gap: 12 }}>
                  <div style={{ fontSize: 20 }}>🛡️</div>
                  <div>
                    <div style={{ fontSize: 12, fontWeight: 800, color: "#e2e8f0", marginBottom: 2 }}>COUNTER BONUS</div>
                    <div style={{ fontSize: 10, color: "#94a3b8", lineHeight: 1.4 }}>If your card counters the opponent's card element, it gains +15 Knock.</div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
