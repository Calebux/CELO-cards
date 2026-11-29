"use client";

import { useEffect, useRef, useState, type CSSProperties } from "react";
import type { SlotResult } from "../lib/combatEngine";
import { getMoveSpec } from "../lib/cardMoves";
import { MoveSignature } from "../components/MoveSignature";
import { ULTIMATE_FINISHER_MS, UltimateFinisher } from "../components/UltimateFinisher";
import type { Character } from "../lib/gameData";
import s from "./clash.module.css";
import { arenaAudio } from "./arenaAudio";

export const CLASH_DURATION = 2400;

export default function PortraitClash({ result, index, reducedMotion, sound, skip, onComplete, player, opponent }: {
  result: SlotResult;
  index: number;
  reducedMotion: boolean;
  sound: boolean;
  skip: boolean;
  onComplete: () => void;
  /** Needed only to play an ultimate's finisher on the slot it fires. */
  player?: Character;
  opponent?: Character;
}) {
  const [finished, setFinished] = useState(false);
  const ultimateSide = result.playerUltimate ? "player" : result.opponentUltimate ? "opponent" : null;
  const ultimateChar = ultimateSide === "player" ? player : ultimateSide === "opponent" ? opponent : undefined;
  const [intro, setIntro] = useState(() => Boolean(ultimateChar?.ultimate) && !skip && !reducedMotion);
  useEffect(() => {
    if (!intro) return;
    if (skip || reducedMotion) { setIntro(false); return; }
    const id = window.setTimeout(() => setIntro(false), ULTIMATE_FINISHER_MS);
    return () => window.clearTimeout(id);
  }, [intro, skip, reducedMotion]);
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
    if (intro) return;
    const timer = window.setTimeout(finish, CLASH_DURATION);
    let cancelSound: (() => void) | undefined;
    const impact = window.setTimeout(() => { if (sound) cancelSound = arenaAudio.clash(); }, 750);
    return () => { window.clearTimeout(timer); window.clearTimeout(impact); cancelSound?.(); };
  }, [skip, reducedMotion, sound, intro]);

  if (intro && ultimateChar && ultimateSide) {
    return <div className={s.cinematic} data-clash-state="ultimate" style={{ overflow: "hidden" }}>
      <UltimateFinisher character={ultimateChar} side={ultimateSide} allowVideo={false} compact />
    </div>;
  }

  const draw = result.winner === "draw";
  const victor = result.winner === "player" ? result.playerCard : result.opponentCard;
  const move = getMoveSpec(victor);
  return <div className={`${s.cinematic} ${finished ? s.finished : ""} ${reducedMotion ? s.reduced : ""}`} data-clash-state={finished ? "settled" : "resolving"} data-winner={result.winner}>
    <div className={s.clashLabel}>CLASH {index.toString().padStart(2, "0")} / 05</div>
    <div className={s.scene}>
      <div className={s.rays} aria-hidden="true" />
      <div className={s.impact} aria-hidden="true" />
      <div className={s.impactRing} aria-hidden="true" />
      {!finished && !reducedMotion && (draw
        ? [result.playerCard, result.opponentCard].map(card => <MoveSignature key={card.id} specs={[getMoveSpec(card)]} seed={card.id} delay={0.75} opacity={0.5} style={{ zIndex: 7 }} />)
        : <MoveSignature specs={[move]} seed={victor.id} delay={0.75} style={{ zIndex: 7 }} />)}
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
      <span>{draw ? "Neither card takes the advantage" : <>{victor.name} · <b style={{ color: move.color }}>{move.callout}</b></>}</span>
      <p>{result.description}</p>
    </div>
  </div>;
}
