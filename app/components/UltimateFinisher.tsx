"use client";

import { useMemo } from "react";
import type { Character } from "../lib/gameData";
import { getUltimateLayers } from "../lib/cardMoves";
import { MoveSignature } from "./MoveSignature";

// The character's ultimate, played full screen on the slot where it fires,
// before the clash itself plays out. Desktop also runs the character's finisher
// video underneath; mobile and MiniPay get the drawn layers only.

export const ULTIMATE_FINISHER_MS = 1700;

const STYLES = `
@keyframes ufIn   { 0% { opacity: 0; } 12% { opacity: 1; } 82% { opacity: 1; } 100% { opacity: 0; } }
@keyframes ufFlash{ 0% { opacity: 0; } 8% { opacity: .9; } 30% { opacity: 0; } 100% { opacity: 0; } }
@keyframes ufName { 0% { transform: scale(2.6); opacity: 0; filter: blur(14px); letter-spacing: 40px; } 30% { transform: scale(.96); opacity: 1; filter: blur(0); letter-spacing: 10px; } 45% { transform: scale(1.03); } 100% { transform: scale(1); letter-spacing: 8px; opacity: 1; } }
@keyframes ufTag  { 0% { transform: translateY(14px); opacity: 0; } 100% { transform: translateY(0); opacity: 1; } }
@keyframes ufBars { 0% { transform: scaleY(0); } 100% { transform: scaleY(1); } }
`;

export function UltimateFinisher({ character, side, allowVideo, compact = false }: {
  character: Character;
  side: "player" | "opponent";
  allowVideo: boolean;
  compact?: boolean;
}) {
  const ult = character.ultimate;
  const layers = useMemo(() => (ult ? getUltimateLayers(ult.effect, character.color) : []), [ult, character.color]);
  if (!ult) return null;
  const color = character.color;

  return (
    <div role="status" aria-label={`${character.name} ultimate: ${ult.name}`} style={{
      position: "absolute", inset: 0, zIndex: 30, overflow: "hidden", pointerEvents: "none",
      animation: `ufIn ${ULTIMATE_FINISHER_MS}ms ease forwards`,
      background: `radial-gradient(ellipse at center, ${color}44 0%, rgba(2,6,23,0.92) 70%)`,
    }}>
      <style>{STYLES}</style>
      {allowVideo && character.finisherVideo && (
        <video src={character.finisherVideo} autoPlay muted playsInline preload="auto" tabIndex={-1}
          style={{ position: "absolute", inset: 0, width: "100%", height: "100%", objectFit: "cover", opacity: 0.55, mixBlendMode: "screen" }} />
      )}
      {/* Letterbox bars: the cue that this is a cinematic beat, not a normal clash */}
      <div style={{ position: "absolute", left: 0, right: 0, top: 0, height: "11%", background: "#000", transformOrigin: "top", animation: "ufBars .25s ease-out both" }} />
      <div style={{ position: "absolute", left: 0, right: 0, bottom: 0, height: "11%", background: "#000", transformOrigin: "bottom", animation: "ufBars .25s ease-out both" }} />

      <MoveSignature specs={layers} seed={`ult:${character.id}`} delay={0.15} />
      <div style={{ position: "absolute", inset: 0, background: "#fff", animation: `ufFlash ${ULTIMATE_FINISHER_MS}ms ease-out forwards` }} />

      <div style={{ position: "absolute", inset: 0, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: compact ? 6 : 10, textAlign: "center", padding: "0 16px" }}>
        <span style={{
          fontSize: compact ? 11 : 14, fontWeight: 800, letterSpacing: 5, color: "#e2e8f0", textTransform: "uppercase",
          animation: "ufTag .35s .2s ease-out both",
        }}>
          {side === "player" ? "Your" : "Rival"} ultimate · {character.name}
        </span>
        <span style={{
          fontSize: compact ? 34 : 76, fontWeight: 900, lineHeight: 1, color, textTransform: "uppercase",
          textShadow: `0 0 30px ${color}, 0 0 80px ${color}aa, 0 4px 0 #000`,
          animation: "ufName .7s .1s cubic-bezier(.2,1,.3,1) both",
        }}>
          {ult.name}
        </span>
        <span style={{
          fontSize: compact ? 12 : 16, fontWeight: 600, color: "rgba(255,255,255,0.8)", maxWidth: 520,
          animation: "ufTag .35s .45s ease-out both",
        }}>
          {ult.description}
        </span>
      </div>
    </div>
  );
}
