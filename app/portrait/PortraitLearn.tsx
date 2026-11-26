"use client";

import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { CARDS, CHARACTERS, type Card } from "../lib/gameData";
import { calcEnergyPool, getTypeAdvantage, resolveRound, resolveSlot, type RoundResult } from "../lib/combatEngine";
import PortraitClash from "./PortraitClash";
import s from "./learn.module.css";

const card = (id: string) => CARDS.find(item => item.id === id)!;
const COUNTERS = [card("direct_impact"), card("guard_stance"), card("mind_game")];
const RIVALS = [card("power_punch"), card("stability"), card("pressure_advance")];
const DECK = ["direct_impact", "storm_kick", "power_punch", "guard_stance", "reversal_edge", "mind_game", "pressure_advance", "evasion"].map(card);
const RIVAL_ORDER = ["power_punch", "mind_game", "guard_stance", "storm_kick", "evasion"].map(card);
const KAIRA = CHARACTERS.find(item => item.id === "kaira")!;
const RIVEN = CHARACTERS.find(item => item.id === "riven")!;
const BUDGET = calcEnergyPool(KAIRA);
const COLORS = { strike: "#ffb17b", defense: "#8acfee", control: "#c4acff" };
const ICONS = { strike: "bolt", defense: "shield", control: "blur_on" };
const LESSONS = ["COUNTER", "OUTSMART", "ORDER"];

function Icon({ name }: { name: string }) { return <span className="material-icons" aria-hidden="true">{name}</span>; }
function Face({ value, compact = false }: { value: Card; compact?: boolean }) {
  return <span className={`${s.face} ${compact ? s.compact : ""}`} style={{ "--accent": COLORS[value.type] } as CSSProperties}>
    <img src={value.image} alt="" draggable={false} />
    <span className={s.type}><Icon name={ICONS[value.type]} />{value.type}</span>
    <strong>{value.name}</strong>
  </span>;
}

/** A local training sandbox. It never creates a match, signs, or writes player rewards. */
export default function PortraitLearn({ close, practice, reducedMotion }: {
  close: () => void; practice?: () => void; reducedMotion: boolean;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const [lesson, setLesson] = useState(0);
  const [challenge, setChallenge] = useState(0);
  const [picked, setPicked] = useState<Card | null>(null);
  const [phase, setPhase] = useState<"choose" | "clash" | "result">("choose");
  const [order, setOrder] = useState<Card[]>([]);
  const [round, setRound] = useState<RoundResult | null>(null);
  const [slot, setSlot] = useState(0);
  const [settled, setSettled] = useState(false);
  const [skip, setSkip] = useState(false);
  const [complete, setComplete] = useState(false);
  const [notice, setNotice] = useState("");
  const energy = order.reduce((sum, item) => sum + item.energyCost, 0);
  const rival = lesson === 0 ? RIVALS[challenge] : card("power_punch");
  const correct = picked && (lesson === 0 ? getTypeAdvantage(picked.type, rival.type) === "win" : picked.id === (challenge === 0 ? "direct_impact" : "evasion"));
  const choices = lesson === 0 ? COUNTERS : challenge === 0 ? [card("power_punch"), card("direct_impact")] : [card("mind_game"), card("evasion")];

  useLayoutEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    dialog.current?.showModal();
    heading.current?.focus({ preventScroll: true });
    return () => { dialog.current?.close(); previous?.focus({ preventScroll: true }); };
  }, []);
  useEffect(() => {
    scroll.current?.scrollTo({ top: 0 });
    heading.current?.focus({ preventScroll: true });
  }, [lesson, challenge, complete, !!round]);
  useEffect(() => {
    if (phase !== "clash") return;
    const timer = window.setTimeout(() => setPhase("result"), reducedMotion ? 0 : 780);
    return () => window.clearTimeout(timer);
  }, [phase, reducedMotion]);

  function choose(value: Card) { setPicked(value); setPhase("clash"); }
  function advance() {
    setPicked(null); setPhase("choose");
    if (challenge < (lesson === 0 ? 2 : 1)) setChallenge(challenge + 1);
    else { setLesson(lesson + 1); setChallenge(0); }
  }
  function restart() {
    setLesson(0); setChallenge(0); setPicked(null); setPhase("choose"); setOrder([]); setRound(null); setSlot(0); setSettled(false); setSkip(false); setComplete(false); setNotice("");
  }
  function toggle(value: Card) {
    if (order.some(item => item.id === value.id)) { setOrder(order.filter(item => item.id !== value.id)); setNotice(`${value.name} removed. Later cards move forward.`); return; }
    if (order.length === 5) { setNotice("Five moves ready. Remove a card to try another."); return; }
    if (energy + value.energyCost > BUDGET) { setNotice(`Only ${BUDGET - energy} energy left. Remove a card to make room.`); return; }
    setOrder([...order, value]); setNotice(`${value.name} added to move ${order.length + 1}.`);
  }

  const title = complete ? "YOU KNOW THE ORDER." : round ? "WATCH YOUR READ PLAY OUT." : ["READ. COUNTER. WIN.", challenge === 0 ? "SAME TYPE. NOW WHAT?" : "EVERY CARD HAS A TWIST.", "FIVE MOVES. YOUR CALL."][lesson];
  const hint = complete ? "Now take your instincts into the arena." : round ? "One slot at a time. More total knock wins the round." : lesson === 0 ? "Your rival has shown their move. Tap the type that counters it." : lesson === 1 ? challenge === 0 ? "Two Strikes. Which card has the higher priority?" : "Strike beats Control… unless an effect changes the rules. Which card avoids all damage?" : "Build a five-card sequence. Tap in play order; tap a selected card to remove it.";

  let feedback = "";
  if (picked && phase === "result") {
    if (lesson === 0) feedback = correct ? `${picked.type.toUpperCase()} beats ${rival.type.toUpperCase()}. You found the type advantage.` : picked.type === rival.type ? "Same type! Priority breaks the tie. Try a different type for the counter." : `${rival.type.toUpperCase()} beats ${picked.type.toUpperCase()}. Look at the counter chain and try again.`;
    else if (challenge === 0) feedback = correct ? "Direct Impact has priority 4; Power Punch has 1. Higher priority acts first in a same-type clash. Knock still determines damage." : "Power Punch hits hard, but its priority is only 1. Pick the faster Strike.";
    else feedback = correct ? `${resolveSlot(picked, rival).description} No knock for either side. Read effects, not just types.` : "Mind Game has no escape effect. Evasion avoids all damage, even against Strike.";
  }

  return <dialog ref={dialog} className={s.dialog} data-reduced={reducedMotion} aria-labelledby="learn-title" onCancel={close} onKeyDown={event => {
    if (event.key !== "Tab") return;
    const controls = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>("button:not(:disabled)"));
    const first = controls[0], last = controls.at(-1);
    if (event.shiftKey && (document.activeElement === first || document.activeElement === heading.current)) {
      event.preventDefault(); last?.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault(); first?.focus();
    }
  }}>
    <div className={s.shell}>
      <header className={s.top}><span><Icon name="school" />TRAINING ARENA</span><button onClick={close} aria-label="Close training"><Icon name="close" /></button></header>
      <nav className={s.progress} aria-label="Training progress">{LESSONS.map((label, i) => <span key={label} aria-current={i === lesson && !complete ? "step" : undefined} data-done={i < lesson || complete}><b>{i < lesson || complete ? "✓" : `0${i + 1}`}</b>{label}<i /></span>)}</nav>
      <div ref={scroll} className={s.scroll}>
        <div className={s.content} key={`${lesson}-${challenge}-${complete}-${!!round}`}>
          <p className={s.eyebrow}>LEARN THE ART OF THE ORDER <span>{complete ? "COMPLETE" : lesson < 2 ? `${challenge + 1} / ${lesson === 0 ? 3 : 2}` : "FINAL LESSON"}</span></p>
          <h1 ref={heading} tabIndex={-1} id="learn-title">{title}</h1><p className={s.hint}>{hint}</p>

          {lesson < 2 && <>
            <div className={s.duel} data-phase={phase} data-correct={!!correct}>
              <div className={s.rival}><small>RIVAL’S MOVE</small><Face value={rival} />{lesson === 1 && <span className={s.stat}>PRIORITY <b>{rival.priority}</b></span>}</div>
              <span className={s.vs}>VS</span><div className={s.response}><small>YOUR COUNTER</small>{picked ? <Face value={picked} /> : <div className={s.unknown}><Icon name="touch_app" /><b>YOUR<br />MOVE</b><span>Choose below</span></div>}{lesson === 1 && picked && <span className={s.stat}>PRIORITY <b>{picked.priority}</b></span>}</div>
              <div className={s.pulse} aria-hidden="true" />
            </div>
            {lesson === 0 && <div className={s.chain} aria-label="Strike beats Control. Control beats Defense. Defense beats Strike."><span>STRIKE <b>›</b></span><span>CONTROL <b>›</b></span><span>DEFENSE <b>›</b></span><span>STRIKE</span></div>}
            <div className={s.feedback} role="status" data-success={phase === "result" && !!correct}><Icon name={phase === "result" ? correct ? "check_circle" : "refresh" : "touch_app"} /><span>{phase === "result" ? feedback : phase === "clash" ? "Reading the clash…" : lesson === 0 ? "Follow the arrows: each type beats the next." : "Inspect the numbers and effects. Then make your read."}</span></div>
            <div className={s.choices} style={{ "--columns": choices.length } as CSSProperties}>{choices.map(value => <button key={value.id} onClick={() => choose(value)} disabled={phase === "clash" || phase === "result" && !!correct} aria-label={`Choose ${value.name}`} aria-pressed={picked?.id === value.id}>
              <Face value={value} compact />{lesson === 1 && <span className={s.choiceDetail}>{challenge === 0 ? `${value.priority} PRIORITY · ${value.knock} KNOCK` : value.id === "evasion" ? "Avoid all damage. Deal none." : "Bait blocks. Disrupt reads."}</span>}
            </button>)}</div>
            <p className={s.footnote}>{lesson === 0 ? "Type is your starting point. Card effects and fighter abilities can change the outcome." : "Same card priority? Your fighter’s priority stat breaks the tie."}</p>
          </>}

          {lesson === 2 && !round && <>
            <div className={s.fighter}><img src={KAIRA.portrait} alt="Kaira" /><span><small>YOUR TRAINING FIGHTER</small><strong>KAIRA</strong><span>First Strike · +2 knock on the opening slot</span></span></div>
            <div className={s.energy}><span>ENERGY <b>{energy} / {BUDGET}</b></span><div role="meter" aria-label="Energy used" aria-valuemin={0} aria-valuemax={BUDGET} aria-valuenow={energy}>{Array.from({ length: BUDGET }, (_, i) => <i key={i} data-lit={i < energy} />)}</div></div>
            <div className={s.sequence} aria-label="Your five moves">{Array.from({ length: 5 }, (_, i) => <button key={i} disabled={!order[i]} aria-label={order[i] ? `Remove move ${i + 1}: ${order[i].name}` : `Empty move ${i + 1}`} onClick={() => toggle(order[i])}><b>0{i + 1}</b>{order[i] ? <img src={order[i].image} alt={order[i].name} /> : <span>+</span>}</button>)}</div>
            <p className={s.orderHint}>01 → 05 · Cards play left to right, once each.</p>
            <div className={s.deck}>{DECK.map(value => <button key={value.id} onClick={() => toggle(value)} aria-label={`${order.includes(value) ? "Remove" : "Add"} ${value.name}, ${value.energyCost} energy`} aria-pressed={order.includes(value)}>
              <Face value={value} compact /><span className={s.cost}><Icon name="bolt" />{value.energyCost}</span>{order.includes(value) && <b className={s.selected}>0{order.indexOf(value) + 1}</b>}
            </button>)}</div>
            <p className={s.notice} role="status">{notice || "A cheap card can be the right counter. Spend with intent."}</p>
          </>}

          {round && !complete && <>
            <div className={s.score}><span>YOU / KAIRA<b>{round.slots.slice(0, slot + (settled ? 1 : 0)).reduce((sum, item) => sum + item.playerKnock, 0)}</b></span><small>KNOCK</small><span>RIVAL / RIVEN<b>{round.slots.slice(0, slot + (settled ? 1 : 0)).reduce((sum, item) => sum + item.opponentKnock, 0)}</b></span></div>
            <div className={s.playback}><PortraitClash key={slot} result={round.slots[slot]} index={slot + 1} reducedMotion={reducedMotion} sound={false} skip={skip} onComplete={() => setSettled(true)} /></div>
            <div className={s.timeline} aria-label="Clash progress">{round.slots.map((item, i) => <span key={i} data-active={slot === i} data-done={i < slot || i === slot && settled}><img src={item.playerCard.image} alt={item.playerCard.name} /><b>0{i + 1}</b></span>)}</div>
            <p className={s.footnote}>Training uses the real combat rules, including fighter passives, critical hits and combos. Opponent orders are hidden in real matches.</p>
          </>}

          {complete && round && <div className={s.finish}>
            <div className={s.emblem}><Icon name="military_tech" /></div><p className={s.eyebrow}>TRAINING COMPLETE</p><h2>{round.roundWinner === "player" ? "A WINNING READ." : round.roundWinner === "draw" ? "EVENLY MATCHED." : "EVERY ROUND TEACHES."}</h2>
            <div className={s.finalScore}><span>YOUR KNOCK<b>{round.totalPlayerKnock}</b></span><i>:</i><span>RIVAL KNOCK<b>{round.totalOpponentKnock}</b></span></div>
            <p>{round.roundWinner === "draw" ? "Equal knock means a drawn round." : "The higher total knock wins the round—not the number of clashes won."} Live matches are first to three round wins; practice is first to two.</p>
            <div className={s.takeaways}><span><Icon name="check" />Read the type. Check the effect.</span><span><Icon name="check" />Use priority in same-type clashes.</span><span><Icon name="check" />Five unique cards. Stay within energy.</span></div>
            <p className={s.footnote}>Free practice needs no sign-in. Training does not spend currency or award points.</p>
          </div>}
        </div>
      </div>
      <footer className={s.footer}>
        {lesson < 2 ? <><span>{phase === "result" && correct ? "GOOD READ. KEEP GOING." : "TAKE YOUR TIME. TRY A MOVE."}</span><button className={s.primary} disabled={phase !== "result" || !correct} onClick={advance}>{challenge === (lesson === 0 ? 2 : 1) ? lesson === 0 ? "Discover the exceptions" : "Build your order" : "Next challenge"}<Icon name="arrow_forward" /></button></>
          : complete ? <><button className={s.primary} onClick={practice ?? close}>{practice ? "Enter free practice" : "Return to the arena"}<Icon name="sports_martial_arts" /></button><button className={s.textButton} onClick={restart}>Replay training</button></>
          : round ? <><span>CLASH {slot + 1} OF 5 · {settled ? "READ THE RESULT" : "ORDER IN MOTION"}</span><button className={s.primary} onClick={() => { if (!settled) { setSkip(true); return; } if (slot === 4) setComplete(true); else { setSlot(slot + 1); setSettled(false); setSkip(false); scroll.current?.scrollTo({ top: 0 }); } }}>{!settled ? "Skip animation" : slot === 4 ? "See what you learned" : "Next clash"}<Icon name="arrow_forward" /></button></>
          : <><span>{order.length} / 5 MOVES · {BUDGET - energy} ENERGY LEFT</span><button className={s.primary} disabled={order.length !== 5} onClick={() => { setRound(resolveRound(order, RIVAL_ORDER, KAIRA, RIVEN)); setSlot(0); setSettled(false); setSkip(false); }}>Lock & watch your order<Icon name="lock" /></button></>}
      </footer>
    </div>
  </dialog>;
}
