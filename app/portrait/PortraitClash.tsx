"use client";

import { useEffect, useRef, useState, type CSSProperties } from "react";
import type { SlotResult } from "../lib/combatEngine";
import s from "./clash.module.css";

export const CLASH_DURATION = 2400;

export default function PortraitClash({ result, index, reducedMotion, sound, skip, onComplete }: {
  result: SlotResult;
  index: number;
  reducedMotion: boolean;
  sound: boolean;
  skip: boolean;
  onComplete: () => void;
}) {
  const [finished, setFinished] = useState(false);
  const completeRef = useRef(onComplete);
  const completed = useRef(false);
  completeRef.current = onComplete;

  useEffect(() => {
    const finish = () => {
      if (completed.current) return;
      completed.current = true;
      setFinished(true);
      completeRef.current();
    };
    if (skip || reducedMotion) { finish(); return; }
    const timer = window.setTimeout(finish, CLASH_DURATION);
    const audio = sound ? new Audio("/Sounds/slot clash sound.mp3") : null;
    if (audio) audio.volume = .35;
    const impact = window.setTimeout(() => { void audio?.play().catch(() => {}); }, 750);
    return () => { window.clearTimeout(timer); window.clearTimeout(impact); audio?.pause(); };
  }, [skip, reducedMotion, sound]);

  const draw = result.winner === "draw";
  const victor = result.winner === "player" ? result.playerCard : result.opponentCard;
  return <div className={`${s.cinematic} ${finished ? s.finished : ""} ${reducedMotion ? s.reduced : ""}`} data-clash-state={finished ? "settled" : "resolving"} data-winner={result.winner}>
    <div className={s.clashLabel}>CLASH {index.toString().padStart(2, "0")} / 05</div>
    <div className={s.scene}>
      <div className={s.rays} aria-hidden="true" />
      <div className={s.impact} aria-hidden="true" />
      <div className={s.impactRing} aria-hidden="true" />
      {Array.from({ length: 12 }, (_, i) => <i key={i} className={s.spark} style={{ "--angle": `${i * 30}deg` } as CSSProperties} aria-hidden="true" />)}
      {(["opponent", "player"] as const).map(side => {
        const card = side === "player" ? result.playerCard : result.opponentCard;
        const winning = result.winner === side;
        return <div key={side} data-card-side={side} data-card-outcome={draw ? "draw" : winning ? "win" : "lose"}
          className={`${s.flyingCard} ${side === "player" ? s.player : s.opponent} ${draw ? s.draw : winning ? s.winner : s.loser}`}
          style={{ "--card-glow": card.color } as CSSProperties}>
          <span className={s.cardOwner}>{side === "player" ? "YOUR CARD" : "OPPONENT"}</span>
          <img src={card.image} alt={card.name} draggable={false} />
          <div className={s.cardName}>{card.name}</div>
        </div>;
      })}
      <span className={s.versus} aria-hidden="true">VS</span>
      <div className={s.damage} aria-hidden={!finished}><span>YOU <b>+{result.playerKnock}</b></span><span>RIVAL <b>+{result.opponentKnock}</b></span></div>
    </div>
    <div className={s.outcome} aria-live="polite" aria-hidden={!finished}>
      <strong>{draw ? "STALEMATE" : result.winner === "player" ? "YOU WIN THE CLASH" : "OPPONENT WINS"}</strong>
      <span>{draw ? "Neither card takes the advantage" : victor.name}</span>
      <p>{result.description}</p>
    </div>
  </div>;
}
