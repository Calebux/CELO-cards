"use client";

import { useEffect, useState } from "react";
import { CARDS, CHARACTERS } from "../lib/gameData";
import { resolveRound, type RoundResult, type SlotResult } from "../lib/combatEngine";
import FighterClash from "./FighterClash";
import { usePortraitSound } from "./usePortraitSound";
import s from "./combat-preview.module.css";

const player = CHARACTERS.find(f => f.id === "kaira")!;
const opponent = { ...CHARACTERS.find(f => f.id === "riven")!, standingArt: "/portrait/fighters/riven-cutout.webp" };
const cards = (ids: string[]) => ids.map(id => CARDS.find(card => card.id === id)!);
const playerOrder = cards(["direct_impact", "guard_stance", "mind_game", "phantom_break", "power_punch"]);
const opponentOrder = cards(["disrupt", "power_punch", "guard_stance", "direct_impact", "mind_game"]);
const idle: SlotResult = { playerCard: playerOrder[0], opponentCard: opponentOrder[0], winner: "draw", playerKnock: 0, opponentKnock: 0, typeAdvantage: "draw", priorityWinner: "tie", description: "Ready to fight." };

export default function PortraitCombatPreview() {
  const [ready, setReady] = useState(false);
  const [round, setRound] = useState<RoundResult | null>(null);
  const [index, setIndex] = useState(0);
  const [settled, setSettled] = useState(false);
  const [run, setRun] = useState(0);
  const [skip, setSkip] = useState(false);
  const [reduced, setReduced] = useState(false);
  const [systemReduced, setSystemReduced] = useState(false);
  const { sound, volume, setSound, onTap } = usePortraitSound();
  const finished = !!round && settled && index === 4;
  useEffect(() => {
    setReady(true);
    const media = window.matchMedia("(prefers-reduced-motion: reduce)");
    const update = () => setSystemReduced(media.matches); update();
    media.addEventListener("change", update); return () => media.removeEventListener("change", update);
  }, []);
  useEffect(() => {
    if (!round || !settled || index === 4) return;
    const timer = window.setTimeout(() => { setSettled(false); setSkip(false); setIndex(index + 1); }, 850);
    return () => window.clearTimeout(timer);
  }, [round, settled, index]);
  const play = () => {
    // An exhibition with legal, fixed loadouts. Results still come from the
    // real combat engine; no account requests or score writes are involved.
    setRound(resolveRound(playerOrder, opponentOrder, player, opponent, { playerUltimateEffect: "guaranteed_crit", playerUltimateSlot: 4 }));
    setIndex(0); setSettled(false); setSkip(false); setRun(value => value + 1);
  };
  const visible = round?.slots.slice(0, index + (settled ? 1 : 0)) ?? [];
  const victor = index === 4 && round && round.roundWinner !== "draw" ? round.roundWinner : null;
  return <main className={s.page} onClickCapture={onTap}>
    <header className={s.header}><a href="/portrait">← ACTION ORDER</a><span>COMBAT PREVIEW</span></header>
    <section className={s.intro}><p>ONE ARENA. FIVE EXCHANGES.</p><h1>Every move<br /> <em>has impact.</em></h1><span>KAIRA / RIVEN · ROOFTOP EXHIBITION</span></section>
    <div className={s.score}><div><small>VANGUARD</small><strong>KAIRA</strong></div><div className={s.numbers}><b>{visible.reduce((n,r) => n + r.playerKnock,0)}</b><span>KNOCK</span><b>{visible.reduce((n,r) => n + r.opponentKnock,0)}</b></div><div><small>SHADOW</small><strong>RIVEN</strong></div></div>
    <FighterClash key={`${run}-${index}`} result={round?.slots[index] ?? idle} player={player} opponent={opponent} index={index + 1} matchVictor={victor}
      sound={sound} volume={volume} reducedMotion={reduced || systemReduced} skip={skip} playing={!!round} onComplete={() => setSettled(true)} />
    <div className={s.progress} aria-label={`${round ? index + (settled ? 1 : 0) : 0} of 5 exchanges complete`}>{Array.from({ length:5 },(_,i)=><i key={i} data-complete={!!round && (i < index || i === index && settled)} data-active={!!round && i === index} />)}</div>
    <footer className={s.controls}>
      <button className={s.play} disabled={!ready || !!round && !finished} onClick={play}>{finished ? "REPLAY MATCH" : round ? `EXCHANGE ${index + 1} / 5` : "PLAY EXHIBITION"}<span>{round && !finished ? "●" : "→"}</span></button>
      {round && !finished && <button className={s.skip} disabled={settled} onClick={() => setSkip(true)}>Skip exchange</button>}
      <div className={s.preferences}><label><input type="checkbox" data-sound-toggle checked={sound} onChange={event=>setSound(event.target.checked)} /> Sound</label><label><input type="checkbox" checked={reduced} onChange={event=>setReduced(event.target.checked)} /> Reduced motion</label></div>
      <p>A one-round exhibition. Kaira’s ultimate closes the sequence.<br />No entry fee or account needed.</p>
    </footer>
  </main>;
}
