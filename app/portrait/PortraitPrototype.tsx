"use client";

import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { CARDS, CHARACTERS as GAME_CHARACTERS, getArenaBackground, type Card, type CardType, type Character } from "../lib/gameData";
import { calcEnergyPool, generateAIOrder, resolveRound, type RoundResult } from "../lib/combatEngine";
import s from "./portrait.module.css";
import PortraitClash from "./PortraitClash";
import PortraitLearn from "./PortraitLearn";
import PortraitHub, { HubNavigation, isHubPage, type HubPage, type PracticeMatch } from "./PortraitHub";

import { usePortraitAccount } from "./usePortraitAccount";
import PortraitCheckout from "./PortraitCheckout";
import { PortraitProgression } from "./PortraitProgression";
import { usePortraitMatch, type MatchChoice } from "./usePortraitMatch";
import { PortraitMatchLobby } from "./PortraitMatchLobby";
import h from "./hub.module.css";
import { useGameStore } from "../lib/gameStore";
import { parkReferralFromUrl } from "../lib/referralPark";
import { usePortraitSound } from "./usePortraitSound";
import { usePortraitArenaAudio } from "./usePortraitArenaAudio";
import { FirstStepsPrompt } from "../components/VerifyPromptModal";

type Stage = HubPage | "fighter" | "opponent" | "loadout" | "combat" | "result" | "starting" | "lobby" | "waiting";
type CardOrigin = { x: number; y: number; width: number; height: number };
type Sheet = { kind: "card"; card: Card; origin?: CardOrigin } | { kind: "review" } | { kind: "help" } | { kind: "exit" } | null;
const TYPES: CardType[] = ["strike", "defense", "control"];
const COLORS = { strike: "#ffb17b", defense: "#8acfee", control: "#c4acff" };
// Transparent portraits let the arena backdrop show through around the fighter.
// Scope the art swap to this portrait experience; the shared roster is unchanged.
const CUTOUTS: Record<string, string> = {
  kenji: "/portrait/fighters/kenji-cutout.webp",
  riven: "/portrait/fighters/riven-cutout.webp",
  zane: "/portrait/fighters/zane-cutout.webp",
};
const CHARACTERS = GAME_CHARACTERS.map(fighter => CUTOUTS[fighter.id]
  ? { ...fighter, portrait: CUTOUTS[fighter.id], standingArt: CUTOUTS[fighter.id] }
  : fighter);

function Icon({ name, size = 20 }: { name: string; size?: number }) {
  return <span aria-hidden="true" className="material-icons" style={{ fontSize: size }}>{name}</span>;
}

function Portrait({ fighter, className = "" }: { fighter: Character; className?: string }) {
  return <img className={`${s.portrait} ${className}`} src={fighter.standingArt} alt="" draggable={false} />;
}

function SheetDialog({ title, children, close, cardPopup = false, origin, reducedMotion = false }: { title: string; children: ReactNode; close: () => void; cardPopup?: boolean; origin?: CardOrigin; reducedMotion?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);
  useLayoutEffect(() => {
    const dialog = ref.current;
    if (!dialog || !cardPopup || reducedMotion || !dialog.animate) return;
    const target = dialog.getBoundingClientRect();
    const dx = origin ? origin.x + origin.width / 2 - (target.x + target.width / 2) : 0;
    const dy = origin ? origin.y + origin.height / 2 - (target.y + target.height / 2) : 16;
    const scale = origin ? Math.max(.18, Math.min(.65, origin.width / target.width)) : .92;
    const animation = dialog.animate([
      { transform: `translate(${dx}px, ${dy}px) scale(${scale})`, opacity: .25 },
      { transform: "translate(0, 0) scale(1)", opacity: 1 },
    ], { duration: 360, easing: "cubic-bezier(.16, 1, .3, 1)" });
    // Turn the card itself while the surrounding details stay readable.
    // The reveal continues after the popup arrives, then settles face-on.
    const art = dialog.querySelector<HTMLElement>(`.${s.detailArt} > .${s.cardArt}`);
    const turn = art?.animate([
      { transform: "perspective(700px) translateY(18px) rotateY(-78deg) rotateZ(-10deg) scale(.8)", opacity: .35, offset: 0 },
      { transform: "perspective(700px) translateY(-3px) rotateY(10deg) rotateZ(2deg) scale(1.04)", opacity: 1, offset: .7 },
      { transform: "perspective(700px) translateY(0) rotateY(0deg) rotateZ(0deg) scale(1)", opacity: 1, offset: 1 },
    ], { duration: 680, delay: 70, fill: "backwards", easing: "cubic-bezier(.22, .7, .3, 1)" });
    return () => { animation.cancel(); turn?.cancel(); };
  }, [cardPopup, origin, reducedMotion]);
  return (
    <dialog ref={ref} className={`${s.sheet} ${cardPopup ? s.cardPopup : ""}`} data-card-popup={cardPopup || undefined} aria-labelledby="portrait-sheet-title" onCancel={close}
      onKeyDown={(event) => {
        if (event.key !== "Tab") return;
        const controls = Array.from(event.currentTarget.querySelectorAll<HTMLElement>(
          'button:not(:disabled), input:not(:disabled), a[href], [tabindex="0"]',
        )).filter((element) => element.getClientRects().length > 0);
        const first = controls[0];
        const last = controls[controls.length - 1];
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault(); last?.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault(); first?.focus();
        }
      }}
      onClick={(event) => { if (event.target === event.currentTarget) close(); }}>
      <div className={s.sheetContent}>
        {!cardPopup && <div className={s.sheetHandle} />}
        <header className={s.sheetHeader}><h2 id="portrait-sheet-title">{title}</h2><button className={s.iconButton} onClick={close} aria-label="Close dialog" autoFocus><Icon name="close" /></button></header>
        {children}
      </div>
    </dialog>
  );
}

function CardArt({ card }: { card: Card }) {
  return <div className={s.cardArt}><img src={card.image} alt="" loading="lazy" draggable={false} /></div>;
}

function TypeLabel({ type }: { type: CardType }) {
  return <span className={s.typeLabel} style={{ color: COLORS[type] }}><Icon size={13} name={type === "strike" ? "flash_on" : type === "defense" ? "shield" : "all_inclusive"} />{type}</span>;
}

export default function PortraitPrototype({ reviewMode = true }: { reviewMode?: boolean }) {
  const account = usePortraitAccount();
  const live = usePortraitMatch();
  const [choice, setChoice] = useState<MatchChoice | null>(null);
  const [liveView, setLiveView] = useState(false);
  const library = CARDS.filter(card => !card.isWild && (!card.isPremium || account.owned.includes(card.id)));
  const [ready, setReady] = useState(false);
  const [stage, setStage] = useState<Stage>("home");
  const [matches, setMatches] = useState<PracticeMatch[]>([]);
  const playerName = account.playerName || (account.connected ? "Player" : "Guest");
  const { sound, volume: soundVolume, setSound } = usePortraitSound();
  const [reduced, setReduced] = useState(false);
  const [systemReduced, setSystemReduced] = useState(false);
  const [settled, setSettled] = useState(0);
  const [skip, setSkip] = useState(false);
  const [fighter, setFighter] = useState(CHARACTERS[0]);
  const [order, setOrder] = useState<Card[]>([]);
  const [filter, setFilter] = useState<CardType | "all">("all");
  const [sheet, setSheet] = useState<Sheet>(null);
  const [announcement, setAnnouncement] = useState("");
  const [practiceRound, setRound] = useState<RoundResult | null>(null);
  const [practiceHistory, setHistory] = useState<RoundResult[]>([]);
  const [revealed, setRevealed] = useState(0);
  const [autoPlay, setAutoPlay] = useState(false);
  const [ultimateUsed, setUltimateUsed] = useState(false);
  const [useUltimate, setUseUltimate] = useState(false);
  const contentRef = useRef<HTMLDivElement>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const liveSession = live.session;
  const liveResult = liveSession?.results.find(item => item.roundNumber === liveSession.roundNumber) ?? null;
  const round = liveSession ? liveResult : practiceRound;
  const history = liveSession ? liveSession.results.filter(item => stage === "result" || item.roundNumber < liveSession.roundNumber) : practiceHistory;
  const targetWins = liveSession ? 3 : 2;
  const opponent = CHARACTERS.find(item => item.id === liveSession?.opponentId) ?? CHARACTERS[fighter.id === "riven" ? 1 : 2];
  usePortraitArenaAudio(stage, fighter.id, opponent.id, sound, soundVolume);
  const energy = order.reduce((sum, card) => sum + card.energyCost, 0);
  const budget = calcEnergyPool(fighter);
  const valid = order.length === 5 && energy <= budget;
  const playerWins = liveSession ? (liveSession.results.filter(item => stage === "result" || item.roundNumber < liveSession.roundNumber).at(-1)?.playerRoundsWon ?? 0) : history.filter((item) => item.roundWinner === "player").length;
  const opponentWins = liveSession ? (liveSession.results.filter(item => stage === "result" || item.roundNumber < liveSession.roundNumber).at(-1)?.opponentRoundsWon ?? 0) : history.filter((item) => item.roundWinner === "opponent").length;
  const matchOver = playerWins >= targetWins || opponentWins >= targetWins;
  const currentSlot = revealed > 0 ? round?.slots[revealed - 1] : null;
  const visibleSlots = round?.slots.slice(0, settled) ?? [];
  const playerKnock = visibleSlots.reduce((total, item) => total + item.playerKnock, 0);
  const opponentKnock = visibleSlots.reduce((total, item) => total + item.opponentKnock, 0);
  const resolving = revealed > settled;
  const hub = isHubPage(stage);

  const lastLivePhase = useRef("");
  useEffect(() => {
    if (!liveSession || !liveView) { lastLivePhase.current = ""; return; }
    const token = `${liveSession.id}:${liveSession.roundNumber}:${liveSession.phase}`;
    if (lastLivePhase.current === token) return;
    lastLivePhase.current = token;
    setStage(liveSession.phase); setSheet(null);
    const selected = CHARACTERS.find(item => item.id === liveSession.fighterId);
    if (selected) setFighter(selected);
    setUltimateUsed(liveSession.ultimateUsed); setUseUltimate(false);
    if (liveSession.phase === "combat") {
      const result = liveSession.results.find(item => item.roundNumber === liveSession.roundNumber);
      setOrder(result?.slots.map(slot => slot.playerCard) ?? []);
      setRevealed(1); setSettled(0); setSkip(false); setAutoPlay(true);
    } else if (liveSession.phase === "loadout") setOrder([]);
  }, [liveSession, liveView]);
  useEffect(() => { setStage(value => isHubPage(value) ? value : "home"); setChoice(null); setOrder([]); setLiveView(false); }, [account.address]);
  useEffect(() => { if (!account.miniPay) parkReferralFromUrl(); }, [account.miniPay]);
  useEffect(() => {
    const mark = useGameStore.getState().markOnboardingStep;
    if (stage === "fighter") mark("create_match");
    if (stage === "opponent") mark("select_fighter");
    if (valid) mark("build_sequence");
    if (stage === "combat") mark("lock_sequence");
    if (stage === "result" && matchOver) mark("finish_match");
  }, [stage, valid, matchOver]);

  // A wallet change or trade can remove a premium card from this account.
  // Keep the editable sequence consistent with current server ownership.
  const ownedIds = account.owned.join(",");
  useEffect(() => {
    const owned = new Set(ownedIds.split(","));
    setOrder(previous => {
      const next = previous.filter(card => !card.isPremium || owned.has(card.id));
      return next.length === previous.length ? previous : next;
    });
  }, [account.address, ownedIds]);

  const inspectCard = (card: Card, source?: HTMLElement) => {
    const rect = (source?.querySelector("img") ?? source)?.getBoundingClientRect();
    setSheet({ kind: "card", card, origin: rect ? { x: rect.x, y: rect.y, width: rect.width, height: rect.height } : undefined });
  };

  const navigate = (page: HubPage) => {
    setLiveView(false); setStage(page); setAutoPlay(false); setSheet(null);
    window.history.pushState(null, "", `${window.location.pathname}${page === "home" ? "" : `#${page}`}`);
  };

  useEffect(() => {
    const restore = () => {
      const page = window.location.hash.slice(1) || "home";
      if (isHubPage(page)) { setLiveView(false); setStage(page); setAutoPlay(false); setSheet(null); }
    };
    restore();
    const media = window.matchMedia("(prefers-reduced-motion: reduce)");
    const motion = () => setSystemReduced(media.matches);
    motion();
    media.addEventListener("change", motion);
    window.addEventListener("popstate", restore);
    return () => { window.removeEventListener("popstate", restore); media.removeEventListener("change", motion); };
  }, []);

  useEffect(() => {
    setReady(true);
  }, []);

  useEffect(() => {
    contentRef.current?.scrollTo({ top: 0 });
    titleRef.current?.focus({ preventScroll: true });
  }, [stage]);

  useEffect(() => {
    if (stage !== "combat" || !autoPlay || revealed >= 5 || sheet || resolving) return;
    const timer = window.setTimeout(() => { setSkip(false); setRevealed((value) => Math.min(5, value + 1)); }, 1600);
    return () => window.clearTimeout(timer);
  }, [stage, autoPlay, revealed, sheet, resolving]);

  const addCard = (card: Card) => {
    if (order.some((item) => item.id === card.id) || order.length >= 5 || energy + card.energyCost > budget) return;
    setOrder([...order, card]);
    setAnnouncement(`${card.name} added to move ${order.length + 1}.`);
    setSheet(null);
  };

  const moveCard = (index: number, direction: number) => {
    const target = index + direction;
    if (target < 0 || target >= order.length) return;
    const next = [...order];
    [next[index], next[target]] = [next[target], next[index]];
    setOrder(next);
    setAnnouncement(`${order[index].name} moved to position ${target + 1}.`);
  };

  const startRound = () => {
    if (!valid || order.some(card => card.isPremium && !account.owned.includes(card.id))) return;
    if (liveSession) { setSheet(null); void live.submit(order, useUltimate); return; }
    const aiOrder = generateAIOrder(opponent, fighter, 1);
    // Fetch the hidden hand before the first reveal so art doesn't pop in
    // halfway through a clash. This only loads local, static image assets.
    for (const card of aiOrder) {
      const image = new Image();
      image.src = card.image;
    }
    setRound(resolveRound(order, aiOrder, fighter, opponent, {
      playerUltimateEffect: useUltimate && !ultimateUsed ? fighter.ultimate?.effect : undefined,
      playerUltimateSlot: 0,
    }));
    if (useUltimate) setUltimateUsed(true);
    setUseUltimate(false);
    setRevealed(1);
    setSettled(0);
    setSkip(false);
    setAutoPlay(true);
    setSheet(null);
    setStage("combat");
  };

  const reset = () => {
    live.leave(); setLiveView(false); setChoice(null);
    setHistory([]); setRound(null); setRevealed(0); setSettled(0); setSkip(false); setAutoPlay(false);
    setUltimateUsed(false); setUseUltimate(false); setOrder([]);
    setFilter("all"); setSheet(null); setStage("fighter");
  };

  const playLive = (value: MatchChoice) => {
    if (live.saved && !live.saved.results.at(-1)?.isMatchOver) { setSheet({ kind: "exit" }); return; }
    reset(); setChoice(value);
  };

  const finishRound = () => {
    if (!round || settled !== 5 || stage !== "combat") return;
    if (liveSession) { live.changePhase("result"); setStage("result"); return; }
    const next = [...history, round];
    setHistory(next);
    const won = next.filter(item => item.roundWinner === "player").length >= 2;
    if (won || next.filter(item => item.roundWinner === "opponent").length >= 2) {
      setMatches(previous => [...previous, { id: Date.now(), fighter, opponent, won, rounds: next }]);
    }
    setStage("result");
  };

  const roundNumber = liveSession?.roundNumber ?? (stage === "result" ? history.length : history.length + 1);
  const step = stage === "fighter" ? 0 : stage === "opponent" ? 1 : stage === "loadout" ? 2 : stage === "combat" ? 3 : 4;
  const inspected = sheet?.kind === "card" ? sheet.card : null;
  const inspectedIndex = inspected ? order.findIndex((item) => item.id === inspected.id) : -1;

  if (!ready) return <div className={s.loading}>Loading Action Order…</div>;

  return (
    <div className={`${s.studio} ${stage === "market" ? s.marketTheme : ""}`} data-market-theme={stage === "market" || undefined}>
      <div className={s.desktopLabel}>ACTION ORDER <span>{account.miniPay ? "MINIPAY" : "MOBILE WEB"}{reviewMode ? " PREVIEW" : ""}</span></div>

      <div className={s.phone} data-portrait-preview data-screen={stage}>
        <header className={s.topbar}>
          <button className={s.iconButton} aria-label={stage === "home" ? "How to play" : "Go back"} onClick={() => {
            if (stage === "home") setSheet({ kind: "help" });
            else if (liveSession && !hub && !(stage === "result" && matchOver)) { setAutoPlay(false); setSheet({ kind: "exit" }); }
            else if (hub || stage === "fighter") navigate("home");
            else if (stage === "opponent") setStage("fighter");
            else if (stage === "loadout" && history.length === 0) setStage("opponent");
            else if (stage === "result" && matchOver) navigate("home");
            else { setAutoPlay(false); setSheet({ kind: "exit" }); }
          }}><Icon name={stage === "home" ? "help_outline" : "arrow_back"} /></button>
          <div className={s.topBrand}>ACTION<span>ORDER</span></div>
          {hub ? <button className={`${s.accountButton} ${account.connected ? s.accountConnected : ""}`} disabled={!account.connected && account.busy && !account.miniPay} aria-busy={!account.connected && account.busy} onClick={() => account.connected || account.miniPay ? navigate("profile") : void account.signIn()} aria-label={account.connected || account.miniPay ? "Open account" : "Sign in"} title={account.connected ? `Open ${playerName}'s profile` : undefined}>
            {account.connected ? <><img src={fighter.portrait} alt="" /><span>{playerName}</span></> : <><span>{account.miniPay ? "WALLET…" : account.busy ? "SIGNING IN…" : "SIGN IN"}</span>{!account.busy && <Icon name={account.miniPay ? "account_balance_wallet" : "login"} size={16} />}</>}
          </button> : <button className={s.practiceBadge} onClick={() => { setAutoPlay(false); setSheet({ kind: "help" }); }}><span className={s.liveDot} />{liveSession ? liveSession.mode.toUpperCase() : choice ? choice.mode.toUpperCase() : "PRACTICE"}</button>}
        </header>
        {hub && stage !== "profile" && !sheet && account.error && <div className={s.accountNotice} role="alert"><p>{account.error}</p><button className={s.iconButton} onClick={() => account.setError("")} aria-label="Dismiss sign-in message"><Icon name="close" size={18} /></button></div>}

        {!hub && stage !== "combat" && <nav className={s.steps} aria-label="Match progress">
          {["Fighter", "Rival", "Cards", "Clash", "Result"].map((label, index) => <span key={label} className={index === step ? s.stepActive : index < step ? s.stepDone : ""} aria-current={index === step ? "step" : undefined}><b>{index < step ? "✓" : `0${index + 1}`}</b>{label}</span>)}
        </nav>}

        <main ref={contentRef} className={s.content}>
          {hub && live.saved && <div className={h.panel} style={{ margin: 18 }}><h2>SAVED ARENA</h2><p className={h.notice}>{live.saved.mode.toUpperCase()} · {live.saved.id}</p><button className={h.action} disabled={live.busy || !account.serviceReady} onClick={() => { lastLivePhase.current = ""; setLiveView(true); void live.resume(); }}>RESUME SAVED MATCH</button>{live.error && <p role="alert">{live.error}</p>}<button className={h.helpButton} onClick={() => setSheet({ kind: "exit" })}>End saved match</button></div>}
          {live.error && !["starting", "lobby", "waiting"].includes(stage) && !hub && <p role="alert" className={h.error} style={{ padding: 16 }}>{live.error}</p>}
          {["starting", "lobby", "waiting"].includes(stage) && <PortraitMatchLobby live={live} openPass={() => navigate("season-pass")} />}
          {hub && <PortraitHub key={stage} page={stage} navigate={navigate} play={reset} playLive={playLive} inspect={inspectCard} help={() => setSheet({ kind: "help" })} fighter={fighter} matches={matches} playerName={playerName} sound={sound} setSound={setSound} reduced={reduced} setReduced={setReduced} />}
          {stage === "fighter" && <>
            <section className={s.fighterHero} style={{ "--fighter-color": fighter.color } as CSSProperties}>
              <div className={s.heroGrid} />
              <div className={s.heroCircle} />
              <span className={s.heroWatermark} aria-hidden="true">{fighter.name}</span>
              <Portrait fighter={fighter} className={s.heroFighter} />
              <div className={s.heroHeading}><p className={s.eyebrow}>FIVE MOVES. ONE WINNER.</p><h1 tabIndex={-1} ref={titleRef}>SELECT YOUR<br />FIGHTER</h1></div>
              <div className={s.fighterIdentity}><span className={s.eyebrow}>{fighter.className} / 0{CHARACTERS.indexOf(fighter) + 1}</span><h2>{fighter.name}</h2><span className={s.fighterTag}><Icon name="bolt" size={16} />{budget} energy per round</span></div>
              <span className={s.verticalLabel} aria-hidden="true">CHOOSE YOUR FIGHTER</span>
            </section>
            <section className={s.fighterDetails}>
              <div className={s.fighterPicker} aria-label="Choose your fighter">{CHARACTERS.filter((item) => !item.isLocked).map((item) => <button key={item.id} className={`${s.fighterOption} ${fighter.id === item.id ? s.fighterSelected : ""}`} aria-label={`Choose ${item.name}`} aria-pressed={fighter.id === item.id} onClick={() => { if (item.id !== fighter.id) { setFighter(item); setOrder([]); setUseUltimate(false); setAnnouncement("Fighter changed. Choose a new five-card sequence."); } }}><div><Portrait fighter={item} /></div><span>{item.name}</span></button>)}</div>
              <div className={s.fighterStats}>{[["Knock", fighter.knockStat], ["Priority", fighter.priorityStat], ["Drain", fighter.drainStat]].map(([label, value]) => <div key={label}><span>{label}</span><strong>{value}<small>/100</small></strong><div className={s.statTrack}><i style={{ width: `${value}%` }} /></div></div>)}</div>
              <div className={s.passive}><span className={s.passiveIcon}><Icon name="auto_awesome" /></span><div><p className={s.eyebrow}>PASSIVE ABILITY</p><strong>{fighter.passive?.name}</strong><p>{fighter.passive?.description}</p></div></div>
            </section>
          </>}

          {stage === "opponent" && <section className={s.matchup} data-reduced-motion={reduced || systemReduced} style={{ "--arena-art": `url("${getArenaBackground(fighter.id, opponent.id)}")`, "--rival-color": opponent.color } as CSSProperties}>
            <header className={s.matchupHeading}><p className={s.eyebrow}>{liveSession ? `${liveSession.mode.toUpperCase()} · FIRST TO THREE${liveSession.eventIndex !== null ? ` · FIGHT ${liveSession.eventIndex + 1}/5` : ""}` : "VS HOUSE · FIRST TO TWO"}</p><h1 ref={titleRef} tabIndex={-1}>KNOW YOUR RIVAL</h1></header>
            <div className={s.faceoff} aria-label={`${fighter.name} versus ${opponent.name}`}>
              <div className={s.faceoffPlayer}><span>YOU</span><Portrait fighter={fighter} /><div><h2>{fighter.name}</h2><p>{fighter.className}</p></div></div>
              <b className={s.faceoffVs} aria-hidden="true">VS</b>
              <div className={s.faceoffRival}><span>{liveSession && liveSession.mode !== "house" ? liveSession.opponentName || "YOUR RIVAL" : "HOUSE OPPONENT"}</span><Portrait fighter={opponent} /><div><h2>{opponent.name}</h2><p>{opponent.className}</p></div></div>
            </div>
            {opponent.taunts?.[0] && <p className={s.rivalTaunt}>“{opponent.taunts[0]}”</p>}
            <div className={s.rivalBrief}>
              <p className={s.eyebrow}>READ YOUR OPPONENT</p>
              <div className={s.passive}><span className={s.passiveIcon}><Icon name="auto_awesome" /></span><div><p className={s.eyebrow}>{opponent.name}’S PASSIVE</p><strong>{opponent.passive?.name}</strong><p>{opponent.passive?.description}</p></div></div>
              <p className={s.rivalHint}>Their cards stay hidden. Build your five moves around what you know.</p>
            </div>
          </section>}

          {stage === "loadout" && <>
            <section className={s.loadoutIntro}>
              <p className={s.eyebrow}>ROUND {roundNumber.toString().padStart(2, "0")} <span>FIRST TO {targetWins} WINS</span></p>
              <div className={s.headingRow}><h1 ref={titleRef} tabIndex={-1}>BUILD YOUR<br /><em>LOADOUT</em></h1><div className={s.miniFighter}><Portrait fighter={fighter} /><span>{fighter.name}</span></div></div>
              <p>{history.length ? "New round. Choose a fresh five-card sequence." : "Choose five cards. Every move is yours."}</p>
              <div className={s.rivalReminder}><img src={opponent.portrait} alt="" /><span><strong>VS {opponent.name}</strong><small>{opponent.passive?.name} · {opponent.passive?.description}</small></span></div>
            </section>
            <section className={s.orderPanel} aria-label="Your five-card order">
              <div className={s.sectionLabel}><h2>Your sequence <span>{order.length}/5</span></h2><span className={s.energy}><Icon name="bolt" size={16} /><b>{budget - energy}</b> energy left</span></div>
              <div className={s.energyTrack} role="meter" aria-label="Energy used" aria-valuenow={energy} aria-valuemin={0} aria-valuemax={budget}><i style={{ width: `${Math.min(100, energy / budget * 100)}%` }} /></div>
              <div className={s.sequence}>{Array.from({ length: 5 }, (_, index) => {
                const card = order[index];
                return card ? <button key={index} className={s.sequenceCard} style={{ "--type-color": COLORS[card.type] } as CSSProperties} onClick={event => inspectCard(card, event.currentTarget)} aria-label={`Move ${index + 1}: ${card.name}. Edit or reorder.`}><span className={s.slotNumber}>0{index + 1}</span><CardArt card={card} /><span className={s.slotName}>{card.name}</span></button> : <div key={index} className={s.emptySlot}><span>0{index + 1}</span><Icon name="add" size={20} /><span>Open</span></div>;
              })}</div>
              <div className={s.sequenceHint}><span>Plays left to right <Icon name="arrow_forward" size={13} /></span><span>{order.length ? "Tap a card to edit" : "Choose from your cards below"}</span></div>
            </section>
            <section className={s.library}>
              <div className={s.sectionLabel}><h2>Your cards</h2><button className={s.textButton} onClick={() => { setOrder([]); setAnnouncement("Sequence cleared. Choose five cards."); }} disabled={order.length === 0}>Clear sequence</button></div>
              <div className={s.filters} role="group" aria-label="Filter cards">{(["all", ...TYPES] as const).map((type) => <button key={type} aria-pressed={filter === type} className={filter === type ? s.filterActive : ""} onClick={() => setFilter(type)}>{type === "all" ? "All cards" : type}</button>)}</div>
              <div className={s.libraryGrid}>{library.filter((card) => filter === "all" || card.type === filter).map((card) => {
                const selected = order.some((item) => item.id === card.id);
                return <button key={card.id} className={`${s.libraryCard} ${selected ? s.cardSelected : ""}`} style={{ "--type-color": COLORS[card.type] } as CSSProperties} onClick={event => inspectCard(card, event.currentTarget)} aria-label={`${card.name}, ${card.type}, ${card.energyCost} energy${selected ? ", in sequence" : ""}. View details.`}>
                  <div className={s.libraryArt}><CardArt card={card} /><span className={s.cardCost}><Icon name="bolt" size={14} />{card.energyCost}</span><span className={s.cardCheck}><Icon name={selected ? "check" : "add"} size={16} /></span></div>
                  <div className={s.libraryCardBody}><TypeLabel type={card.type} /><h3>{card.name}</h3><div className={s.cardNumbers}><span><b>{card.knock}</b> Knock</span><span><b>{card.priority}</b> Priority</span></div></div>
                </button>;
              })}</div>
              <p className={s.libraryFootnote}>Strike beats Control. Control beats Defense.<br />Defense beats Strike. The right order changes everything.</p>
            </section>
          </>}

          {stage === "combat" && round && <section className={s.combat} style={{ "--arena-art": `url("${getArenaBackground(fighter.id, opponent.id)}")` } as CSSProperties}>
            <div className={s.battleHeading}><p className={s.eyebrow}>ROUND {roundNumber.toString().padStart(2, "0")}</p><h1 ref={titleRef} tabIndex={-1}>BATTLE ARENA</h1><span>{playerWins} <i>:</i> {opponentWins}</span></div>
            <div className={`${s.combatFighter} ${s.opponent}`}><div className={s.avatar}><Portrait fighter={opponent} /></div><div><p className={s.eyebrow}>OPPONENT</p><h2>{opponent.name}</h2></div><div className={s.knockTotal}><strong>{opponentKnock}</strong><span>Knock dealt</span></div></div>
            <div className={s.hiddenSequence} aria-label={`${settled} of 5 opponent moves revealed`}>{round.slots.map((slot, index) => <div key={index} className={index === revealed - 1 ? s.activeMiniCard : ""}>{index < settled ? <><CardArt card={slot.opponentCard} /><span>{slot.opponentKnock}</span></> : <span className={s.cardBack}>AO<small>0{index + 1}</small></span>}</div>)}</div>
            <div className={s.clashArena}>
              {currentSlot && <PortraitClash key={`${history.length}-${revealed}`} result={currentSlot} index={revealed} reducedMotion={reduced || systemReduced} sound={sound} skip={skip} onComplete={() => setSettled(revealed)} player={fighter} opponent={opponent} />}
            </div>
            <div className={s.hiddenSequence} aria-label="Your sequence">{order.map((card, index) => <div key={card.id} className={index === revealed - 1 ? s.activeMiniCard : ""}><CardArt card={card} /><span>{index < settled ? `+${round.slots[index].playerKnock}` : `0${index + 1}`}</span></div>)}</div>
            <div className={s.combatFighter}><div className={s.avatar}><Portrait fighter={fighter} /></div><div><p className={s.eyebrow}>YOU</p><h2>{fighter.name}</h2></div><div className={s.knockTotal}><strong>{playerKnock}</strong><span>Knock dealt</span></div></div>
          </section>}

          {stage === "result" && round && <section className={s.results}>
            <div className={s.resultHero}>
              <span className={s.resultLaurel}><Icon name={matchOver ? "emoji_events" : "sports_martial_arts"} size={38} /></span>
              <p className={s.eyebrow}>{matchOver ? "MATCH COMPLETE" : `ROUND ${roundNumber.toString().padStart(2, "0")} COMPLETE`}</p>
              <h1 ref={titleRef} tabIndex={-1}>{matchOver ? (playerWins >= targetWins ? "Victory is yours." : "A worthy fight.") : round.roundWinner === "player" ? "Well played." : round.roundWinner === "draw" ? "Perfectly matched." : "Read. Adapt. Return."}</h1>
              <p>{matchOver ? (playerWins >= targetWins ? "Good reads. Better execution." : "Every clash teaches you something.") : round.roundWinner === "player" ? "Your sequence won this round." : round.roundWinner === "draw" ? "A tied round. Neither fighter takes a point." : `${opponent.name} takes this round. Your next move matters.`}</p>
              <div className={s.resultScore}><div><div className={s.resultAvatar}><Portrait fighter={fighter} /></div><span>{fighter.name}</span></div><strong>{playerWins}<i>:</i>{opponentWins}</strong><div><div className={s.resultAvatar}><Portrait fighter={opponent} /></div><span>{opponent.name}</span></div></div>
              <span className={s.roundsLabel}>ROUNDS WON · FIRST TO {targetWins}</span>
            </div>
            <div className={s.roundBreakdown}><div className={s.sectionLabel}><h2>Round breakdown</h2><span>{round.totalPlayerKnock} : {round.totalOpponentKnock} knock</span></div><div className={s.breakdownHead}><span>YOUR MOVE</span><span>THEIR MOVE</span><span>KNOCK</span></div>{round.slots.map((slot, index) => <div className={s.breakdownRow} key={index}><span><small>0{index + 1}</small>{slot.playerCard.name}</span><span>{slot.opponentCard.name}</span><strong className={slot.playerKnock > slot.opponentKnock ? s.positive : ""}>{slot.playerKnock}<i>:</i>{slot.opponentKnock}</strong></div>)}</div>
            {liveSession && matchOver && <div className={h.panel}><h2>{liveResult?.pointsEarned !== undefined ? `${liveResult.pointsEarned} POINTS EARNED` : "RESULT SAVED"}</h2><p className={h.notice}>Your live result and card progress are saved to your account.</p>{liveSession.eventIndex !== null && <><p>UPPER CHAMBER · FIGHT {liveSession.eventIndex + 1} OF 5</p>{liveSession.eventIndex === 4 && playerWins >= 3 ? <><button className={h.action} disabled={live.busy || !!liveSession.eventMessage || liveSession.difficulty < 2} onClick={() => void live.completeEvent()}>SAVE CHAMBER COMPLETION</button>{liveSession.difficulty < 2 && <p className={h.notice}>Chamber completion bonuses require a Hard run. You still earned each match’s points.</p>}{liveSession.eventMessage && <p role="status">{liveSession.eventMessage}</p>}</> : <button className={h.action} disabled={live.busy} onClick={() => void live.nextFight()}>{playerWins >= 3 ? "MEET THE NEXT OPPONENT" : "REMATCH THIS OPPONENT"}</button>}</>}{liveSession.mode === "house" && live.canRecordHouse && <><p className={h.notice}>Optional: record this match on Celo. Only a network fee applies.</p><button className={h.action} disabled={live.busy || liveSession.registryConfirmed} onClick={() => void live.recordHouse()}>{liveSession.registryConfirmed ? "RECORDED ON CELO" : liveSession.registryHash ? "CHECK MATCH RECORD" : "RECORD MATCH ON CELO"}</button></>}<button className={h.action} onClick={() => navigate("rewards")}>VIEW REWARDS</button></div>}
            <div className={s.resultNote}><Icon name="lightbulb" size={19} /><p>{matchOver ? "Try another fighter. Different passives open up a different way to play." : "Keep what worked. Tap a card in your sequence to change its position before the next round."}</p></div>
          </section>}
        </main>

        {!hub && <footer className={s.footer}>
          {stage === "fighter" && <><div className={s.footerCaption}><span>YOUR FIGHTER</span><strong>{fighter.name} <small>/ {fighter.className}</small></strong></div><button className={s.primaryButton} disabled={live.busy} onClick={() => { if (choice) { setLiveView(true); void live.begin(choice, fighter.id); } else setStage("opponent"); setAnnouncement(""); }}>Meet your opponent <Icon name="arrow_forward" /></button></>}
          {stage === "opponent" && <><div className={s.footerLine}><span>{fighter.name} vs {opponent.name}</span><span>Next: choose your cards</span></div><button className={s.primaryButton} onClick={() => { if (liveSession) live.changePhase("loadout"); else setStage("loadout"); }}>Build your order <Icon name="style" /></button></>}
          {stage === "loadout" && <><div className={s.footerLine}><span><b>{order.length} of 5</b> cards ready</span><span>{energy}/{budget} energy</span></div><button className={s.primaryButton} disabled={!valid} onClick={() => setSheet({ kind: "review" })}>{valid ? "Review & lock order" : `Choose ${5 - order.length} more ${5 - order.length === 1 ? "card" : "cards"}`}<Icon name="arrow_forward" /></button></>}
          {stage === "combat" && <><div className={s.footerLine}><span>{resolving ? `Resolving clash ${revealed}…` : settled === 5 ? "All five clashes resolved" : `${settled} of 5 clashes resolved`}</span><button className={s.textButton} disabled={settled === 5} onClick={() => setAutoPlay(!autoPlay)}><Icon name={autoPlay ? "pause" : "play_arrow"} size={16} />{autoPlay ? "Pause auto-play" : "Auto-play"}</button></div><button className={s.primaryButton} onClick={() => {
            setAutoPlay(false);
            if (resolving) setSkip(true);
            else if (settled < 5) { setSkip(false); setRevealed(revealed + 1); }
            else finishRound();
          }}>{resolving ? "Skip animation" : settled === 5 ? "See round result" : "Next clash"}<Icon name={resolving ? "fast_forward" : "arrow_forward"} /></button></>}
          {stage === "result" && <><div className={s.footerLine}><span>{matchOver ? liveSession ? "Match complete" : "Practice complete" : `Next: round ${history.length + 1}`}</span><span>{matchOver ? liveSession ? "Your result is saved." : "No stakes. Just strategy." : "Build a fresh sequence"}</span></div><button className={s.primaryButton} onClick={() => { if (matchOver) { if (liveSession) { live.leave(); navigate("create"); } else reset(); } else if (liveSession) live.nextRound(); else { setRound(null); setOrder([]); setUseUltimate(false); setStage("loadout"); } }}>{matchOver ? "Play again" : "Prepare next round"}<Icon name={matchOver ? "replay" : "arrow_forward"} /></button></>}
          {stage === "result" && matchOver && <button className={s.returnHome} onClick={() => navigate("home")}>RETURN TO HOMEPAGE <Icon name="home" size={16} /></button>}
        </footer>}
        {hub && <HubNavigation page={stage} navigate={navigate} />}
        <p className={s.srOnly} role="status">{announcement}</p>
      </div>

      {/* Verify → claim G$ → ₦100 airtime → vote. Home screen only: never mid-match, and the profile already has the G$ card. */}
      {stage === "home" && !sheet && account.connected && !account.miniPay && account.address && <FirstStepsPrompt address={account.address} playerName={account.playerName} />}
      {sheet?.kind === "help" && <PortraitLearn close={() => setSheet(null)} practice={hub && !live.saved ? () => { setSheet(null); reset(); } : undefined} reducedMotion={reduced || systemReduced} />}
      {sheet && sheet.kind !== "help" && <SheetDialog cardPopup={sheet.kind === "card"} origin={sheet.kind === "card" ? sheet.origin : undefined} reducedMotion={reduced || systemReduced} title={sheet.kind === "card" ? sheet.card.name : sheet.kind === "review" ? "Your order. Your call." : sheet.kind === "exit" ? liveSession || live.saved ? "Leave this arena?" : "Leave this practice?" : "Five moves ahead."} close={() => setSheet(null)}>
        {inspected && <>
          <div className={s.detailArt}><CardArt card={inspected} /><div><TypeLabel type={inspected.type} /><p>{inspected.effect}</p></div></div>
          <div className={s.detailStats}><div><strong>{inspected.knock}</strong><span>Knock</span></div><div><strong>{inspected.priority}</strong><span>Priority</span></div><div><strong>{inspected.energyCost}</strong><span>Energy</span></div></div>
          {stage !== "loadout" ? <><p className={s.sheetHint}>{inspected.isPremium ? "Premium card · Verified purchases are saved to your wallet." : "Part of your starting collection. Use this card when building your loadout."}</p>{<PortraitProgression key={`progress:${account.address}:${inspected.id}`} card={inspected} />}{inspected.isPremium && <PortraitCheckout key={`${account.address}:${inspected.id}`} card={inspected} />}<button className={s.primaryButton} onClick={() => setSheet(null)}>Back to cards <Icon name="check" /></button></> : inspectedIndex >= 0 ? <><div className={s.reorder}><button className={s.secondaryButton} disabled={inspectedIndex === 0} onClick={() => moveCard(inspectedIndex, -1)} aria-label="Move card earlier"><Icon name="arrow_back" />Earlier</button><span>MOVE <b>0{inspectedIndex + 1}</b></span><button className={s.secondaryButton} disabled={inspectedIndex === order.length - 1} onClick={() => moveCard(inspectedIndex, 1)} aria-label="Move card later">Later<Icon name="arrow_forward" /></button></div><button className={s.primaryButton} onClick={() => setSheet(null)}>Keep in sequence <Icon name="check" /></button><button className={s.removeButton} onClick={() => { setOrder(order.filter((card) => card.id !== inspected.id)); setAnnouncement(`${inspected.name} removed.`); setSheet(null); }}>Remove from sequence</button></> : <>
            <p className={s.sheetHint}>{order.length === 5 ? "Your sequence is full. Remove a card to make room." : energy + inspected.energyCost > budget ? `This card needs ${inspected.energyCost} energy. You have ${budget - energy} left.` : `Add to move 0${order.length + 1} · ${budget - energy - inspected.energyCost} energy will remain`}</p>
            <button className={s.primaryButton} disabled={order.length >= 5 || energy + inspected.energyCost > budget} onClick={() => addCard(inspected)}>Add to sequence <Icon name="add" /></button>
          </>}
        </>}
        {sheet.kind === "review" && <>
          <p className={s.sheetHint}>Your cards will play in this order. Once locked, the round begins.</p>
          <ol className={s.reviewList}>{order.map((card, index) => <li key={card.id}><span>0{index + 1}</span><TypeLabel type={card.type} /><strong>{card.name}</strong><small>{card.energyCost}<Icon name="bolt" size={13} /></small></li>)}</ol>
          <label className={s.ultimate}><input type="checkbox" checked={useUltimate} disabled={ultimateUsed || !!liveSession && liveSession.mode !== "house"} onChange={(event) => setUseUltimate(event.target.checked)} /><span><strong>{fighter.ultimate?.name} {ultimateUsed ? "· used" : "· ultimate"}</strong><small>{liveSession && liveSession.mode !== "house" ? "Ultimates are available in House and practice matches." : ultimateUsed ? "Your ultimate has been used this match." : `${fighter.ultimate?.description}. Applies to move 1; once per match.`}</small></span></label>
          <button className={s.primaryButton} onClick={startRound}>Lock order & fight <Icon name="lock" size={18} /></button><button className={s.removeButton} onClick={() => setSheet(null)}>Keep editing</button>
        </>}

        {sheet.kind === "exit" && <>{live.error && <p className={h.error} role="alert">{live.error}</p>}<p className={s.sheetHint}>{liveSession || live.saved ? "You can return home and resume this match later. Ending a multiplayer match forfeits your place." : "This practice match will reset."}</p><button className={s.primaryButton} onClick={() => setSheet(null)}>Stay in the fight</button>{(liveSession || live.saved) && <button className={s.secondaryButton} onClick={() => { navigate("home"); }}>Save & return home</button>}<button className={s.removeButton} disabled={live.busy} onClick={async () => { if (liveSession || live.saved) { if (!await live.abandon()) return; } reset(); navigate("home"); }}>{liveSession || live.saved ? "End match" : "Leave practice"}</button></>}

      </SheetDialog>}
    </div>
  );
}
