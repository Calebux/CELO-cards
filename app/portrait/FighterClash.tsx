"use client";

import { useEffect, useRef, useState, type CSSProperties } from "react";
import type { Character } from "../lib/gameData";
import type { SlotResult } from "../lib/combatEngine";
import { describeExchange, EXCHANGE_DURATION, EXCHANGE_IMPACT, KNOCKOUT_DURATION, type ExchangePhase, type FighterSide } from "./fighterExchange";
import s from "./fighter-clash.module.css";

export default function FighterClash({ result, player, opponent, index, reducedMotion, sound, volume = 1, skip, onComplete, matchVictor = null, playing = true }: {
  result: SlotResult; player: Character; opponent: Character; index: number;
  reducedMotion: boolean; sound: boolean; volume?: number; skip: boolean; onComplete: () => void;
  matchVictor?: FighterSide | null;
  playing?: boolean;
}) {
  const [phase, setPhase] = useState<ExchangePhase>("idle");
  const completed = useRef(false);
  const callback = useRef(onComplete); callback.current = onComplete;
  const prefs = useRef({ sound, volume }); prefs.current = { sound, volume };
  const audio = useRef<HTMLAudioElement | null>(null);
  const exchange = describeExchange(result);
  const duration = matchVictor ? KNOCKOUT_DURATION : EXCHANGE_DURATION;

  useEffect(() => {
    if (!playing) return;
    const finish = () => {
      setPhase("settled");
      if (!completed.current) { completed.current = true; callback.current(); }
    };
    if (skip || reducedMotion) { finish(); return; }
    const schedule: [ExchangePhase, number][] = [
      ["windup", 280], ["attack", 600], ["impact", EXCHANGE_IMPACT],
      // A heavy hit freezes the contact pose for 120 ms. Camera recoil starts
      // with the reaction, so the hit stop doesn't fight another animation.
      ["reaction", EXCHANGE_IMPACT + (exchange.heavy ? 120 : 65)], ["recover", 1510],
      ...(matchVictor ? [["knockout", EXCHANGE_DURATION] as [ExchangePhase, number]] : []),
    ];
    const timers = schedule.map(([next, at]) => window.setTimeout(() => setPhase(next), at));
    timers.push(window.setTimeout(finish, duration));
    timers.push(window.setTimeout(() => {
      if (!prefs.current.sound || !prefs.current.volume) return;
      const clip = new Audio("/Sounds/slot clash sound.mp3");
      clip.volume = .3 * prefs.current.volume; audio.current = clip;
      void clip.play().catch(() => {});
    }, EXCHANGE_IMPACT));
    return () => { timers.forEach(window.clearTimeout); audio.current?.pause(); };
  }, [skip, reducedMotion, duration, exchange.heavy, matchVictor, playing]);
  useEffect(() => { if (!sound || volume === 0) audio.current?.pause(); }, [sound, volume]);

  const settled = phase === "settled";
  const verdict = !!matchVictor && (phase === "knockout" || settled);
  const visible = ["reaction", "recover", "knockout", "settled"].includes(phase);
  const effectActive = phase === "impact" || phase === "reaction";
  const camera = verdict ? "knockout" : exchange.decisive ? "decisive" : "steady";
  const actionFor = (side: FighterSide) => {
    if (verdict) return side === matchVictor ? "victory" : "knockout";
    if (exchange.draw) return "clash";
    if (exchange.blocked) return side === exchange.winner ? "block" : "blocked";
    return side === exchange.winner ? (exchange.type === "control" ? "cast" : "strike") : "hit";
  };
  const effectX = exchange.draw ? "50%" : exchange.blocked ? (exchange.winner === "player" ? "42%" : "58%") : (exchange.winner === "player" ? "61%" : "39%");

  return <div className={s.exchange} data-fighter-exchange data-exchange-index={index} data-phase={phase} data-clash-state={settled ? "settled" : "resolving"}
    data-winner={result.winner} data-heavy={exchange.heavy} data-camera={camera} data-reduced-motion={reducedMotion}
    style={{ "--effect-x": effectX, "--effect-color": exchange.type === "strike" ? "#ffc078" : exchange.type === "defense" ? "#8de4ff" : "#c2a0ff" } as CSSProperties}>
    <div className={s.caption}><span>ROOFTOP ARENA</span><span>CLASH {String(index).padStart(2,"0")} / 05</span></div>
    <div className={s.viewport} role="img" aria-label={`${player.name} versus ${opponent.name}: ${visible ? result.description : "exchanging moves"}`}>
      <div className={s.camera} data-camera-layer>
        <div className={s.shake}>
          <div className={s.backdrop} />
          <div className={s.horizon} />
          <div className={s.floor} />
          {(["player", "opponent"] as const).map(side => {
            const fighter = side === "player" ? player : opponent;
            return <div key={side} className={`${s.fighter} ${side === "player" ? s.left : s.right}`} data-fighter={fighter.id} data-side={side} data-action={actionFor(side)}>
              <div className={s.shadow} />
              <div className={s.motion} data-fighter-motion><div className={s.breath}><img src={fighter.standingArt} alt="" draggable={false} className={s.art} /></div></div>
              <div className={s.aura} />
            </div>;
          })}
          <div className={s.effects} data-effect={exchange.draw ? "clash" : exchange.type} data-active={effectActive} aria-hidden="true">
            <div className={s.flash} />
            <div className={s.slash} />
            <div className={s.shield}><i /><i /><i /></div>
            <div className={s.pulse} /><div className={s.pulseEcho} />
            {Array.from({ length: 10 }, (_, i) => <i key={i} className={s.spark} style={{ "--angle": `${i * 36}deg`, "--reach": `${38 + i % 3 * 14}px` } as CSSProperties} />)}
          </div>
        </div>
      </div>
      <div className={s.vignette} />
      <div className={s.callout} data-visible={effectActive || verdict} aria-hidden="true">{verdict ? "KNOCKOUT" : exchange.draw ? "CLASH" : exchange.blocked ? "BLOCKED" : exchange.type === "control" ? "DISRUPTED" : exchange.heavy ? "HEAVY HIT" : "STRIKE"}</div>
      <div className={s.totals} data-visible={visible}><span>YOU <b>+{result.playerKnock}</b></span><span>RIVAL <b>+{result.opponentKnock}</b></span></div>
    </div>
    <div className={s.cards}>
      {(["player", "opponent"] as const).map(side => {
        const card = side === "player" ? result.playerCard : result.opponentCard;
        const outcome = exchange.draw ? "draw" : result.winner === side ? "win" : "lose";
        return <div key={side} className={s.card} data-card-side={side} data-card-outcome={outcome} data-revealed={visible} style={{ "--card-color": card.color } as CSSProperties}>
          <img src={card.image} alt="" /><div><small>{side === "player" ? "YOU" : "RIVAL"} / {card.type}</small><strong>{card.name}</strong></div>
          <b>{visible ? `+${side === "player" ? result.playerKnock : result.opponentKnock}` : "—"}</b>
        </div>;
      })}
    </div>
    <div className={s.outcome} aria-live="polite">
      <strong>{settled ? matchVictor ? `${matchVictor === "player" ? player.name : opponent.name} WINS THE MATCH` : exchange.draw ? "STALEMATE" : result.winner === "player" ? "YOU WIN THE CLASH" : "OPPONENT WINS" : ""}</strong>
      <p>{settled ? result.description : ""}</p>
    </div>
  </div>;
}
