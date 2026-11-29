import type { Card, Character } from "./gameData";

// ── Card move signatures ─────────────────────────────────────────────────────
// Every card gets its own animation: a pattern plus the parameters that shape
// it (angle, density, colours) and a one-line callout. Two cards may share a
// pattern, but never the same combination, so no two moves look alike.
//
// The signature is drawn in code (see components/MoveSignature.tsx), so it plays
// everywhere, including mobile and MiniPay where the action videos are skipped
// to save data.

export type MovePattern =
  | "slash" | "burst" | "bolt" | "dome" | "vortex" | "shatter" | "dash" | "chains"
  | "flames" | "collapse" | "glitch" | "spear" | "fang" | "ripple" | "halo" | "box";

export type MoveSpec = {
  pattern: MovePattern;
  color: string;
  accent: string;
  /** Degrees. Direction of travel for directional patterns. */
  angle: number;
  /** Density: blades, rays, rings, shards, links… */
  count: number;
  /** Reverse the motion (spin direction, travel direction). */
  reverse?: boolean;
  /** Duration multiplier: <1 is snappier, >1 heavier. */
  tempo?: number;
  callout: string;
};

const MOVES: Record<string, MoveSpec> = {
  // ── Base strikes
  phantom_break:     { pattern: "glitch",   color: "#fbac4b", accent: "#e0e7ff", angle: -8,  count: 7,  callout: "SPECTRAL PHASE" },
  storm_kick:        { pattern: "bolt",     color: "#f97316", accent: "#fde047", angle: 32,  count: 3,  tempo: 0.8, callout: "AERIAL STORM" },
  power_punch:       { pattern: "burst",    color: "#ef4444", accent: "#fecaca", angle: 0,   count: 12, callout: "CLEAN OPENING" },
  direct_impact:     { pattern: "spear",    color: "#f59e0b", accent: "#fff7ed", angle: 0,   count: 3,  tempo: 0.8, callout: "NO ROOM TO REACT" },
  finisher:          { pattern: "shatter",  color: "#d4a017", accent: "#fff3c4", angle: 0,   count: 16, tempo: 1.2, callout: "THE ORDER ENDS HERE" },
  berserk_surge:     { pattern: "flames",   color: "#ef4444", accent: "#7f1d1d", angle: 0,   count: 22, tempo: 1.2, callout: "ABYSSAL FURY" },
  javelin_dive:      { pattern: "spear",    color: "#93c5fd", accent: "#ffffff", angle: 28,  count: 5,  callout: "PIERCING DIVE" },
  aerial_spear_fist: { pattern: "bolt",     color: "#f97316", accent: "#ffffff", angle: -62, count: 1,  tempo: 1.1, callout: "THUNDER DESCENT" },

  // ── Base defense
  guard_stance:      { pattern: "dome",     color: "#60a5ce", accent: "#dbeafe", angle: 0,   count: 6,  callout: "HOLD THE LINE" },
  stability:         { pattern: "ripple",   color: "#3b82f6", accent: "#bfdbfe", angle: 0,   count: 3,  tempo: 1.3, callout: "UNMOVED" },
  reversal_edge:     { pattern: "slash",    color: "#06b6d4", accent: "#ecfeff", angle: 155, count: 2,  reverse: true, callout: "REFLECTED" },
  anticipation:      { pattern: "halo",     color: "#22d3ee", accent: "#cffafe", angle: 0,   count: 3,  callout: "READ IT COMING" },

  // ── Base control
  mind_game:         { pattern: "glitch",   color: "#a855f7", accent: "#f0abfc", angle: 6,   count: 11, tempo: 1.2, callout: "FALSE THREAT" },
  evasion:           { pattern: "dash",     color: "#8b5cf6", accent: "#ede9fe", angle: 180, count: 6,  callout: "ALREADY GONE" },
  pressure_advance:  { pattern: "ripple",   color: "#c084fc", accent: "#f5d0fe", angle: 0,   count: 6,  tempo: 0.8, callout: "STEP BY STEP" },
  disrupt:           { pattern: "vortex",   color: "#d946ef", accent: "#fae8ff", angle: 0,   count: 3,  reverse: true, callout: "TURNED AROUND" },
  run_away:          { pattern: "dash",     color: "#38bdf8", accent: "#e0f2fe", angle: 0,   count: 9,  tempo: 0.7, callout: "LIVE TO FIGHT" },
  inner_focus:       { pattern: "vortex",   color: "#4ade80", accent: "#dcfce7", angle: 0,   count: 5,  tempo: 1.3, callout: "INNER VORTEX" },

  // ── Market cards
  rko:               { pattern: "burst",    color: "#ef4444", accent: "#ffffff", angle: 0,   count: 24, tempo: 0.7, callout: "OUT OF NOWHERE" },
  go_to_hell:        { pattern: "flames",   color: "#f97316", accent: "#fde047", angle: 0,   count: 30, tempo: 1.4, callout: "ANNIHILATION" },
  headbutt:          { pattern: "shatter",  color: "#d946ef", accent: "#fdf4ff", angle: 0,   count: 7,  tempo: 0.7, callout: "STAGGERED" },
  darkness_repellent:{ pattern: "dome",     color: "#8b5cf6", accent: "#c4b5fd", angle: 0,   count: 8,  tempo: 1.2, callout: "DARKNESS REPELLED" },
  no_drain:          { pattern: "halo",     color: "#4ade80", accent: "#bbf7d0", angle: 0,   count: 1,  tempo: 1.2, callout: "NO DRAIN" },
  bite:              { pattern: "fang",     color: "#f59e0b", accent: "#fffbeb", angle: 0,   count: 6,  callout: "SNEAK BITE" },

  // ── Bad cards
  cage:              { pattern: "box",      color: "#f43f5e", accent: "#ffe4e6", angle: 0,   count: 3,  callout: "CAGED" },
  ethereal_form:     { pattern: "glitch",   color: "#a78bfa", accent: "#ffffff", angle: 90,  count: 5,  tempo: 1.4, callout: "PHASED OUT" },
  fire:              { pattern: "flames",   color: "#f97316", accent: "#fbbf24", angle: 0,   count: 14, callout: "SCORCHED" },
  grab:              { pattern: "chains",   color: "#22d3ee", accent: "#cffafe", angle: 0,   count: 3,  callout: "DRAGGED IN" },
  gravity_well:      { pattern: "collapse", color: "#7c3aed", accent: "#c4b5fd", angle: 0,   count: 5,  tempo: 1.3, callout: "ARENA COLLAPSE" },
  halo_knee_jab:     { pattern: "halo",     color: "#f59e0b", accent: "#fef3c7", angle: 18,  count: 2,  tempo: 0.7, callout: "HALO KNEE" },
  halo_shield:       { pattern: "dome",     color: "#38bdf8", accent: "#fef9c3", angle: 0,   count: 12, callout: "RADIANT GUARD" },
  jaw_breaker:       { pattern: "shatter",  color: "#ef4444", accent: "#fee2e2", angle: 0,   count: 10, tempo: 1.3, callout: "JAW BREAKER" },
  lightning:         { pattern: "bolt",     color: "#fde047", accent: "#ffffff", angle: 0,   count: 5,  tempo: 0.6, callout: "INSTANT" },
  shadow_bind:       { pattern: "chains",   color: "#8b5cf6", accent: "#ddd6fe", angle: 0,   count: 6,  tempo: 1.2, callout: "BOUND IN SHADOW" },
  downslide:         { pattern: "dash",     color: "#10b981", accent: "#d1fae5", angle: 8,   count: 4,  reverse: true, callout: "LOW SLIDE" },
};

const FALLBACK_BY_TYPE: Record<Card["type"], MovePattern[]> = {
  strike: ["slash", "burst", "shatter", "spear"],
  defense: ["dome", "ripple", "halo"],
  control: ["vortex", "glitch", "chains", "collapse"],
};

function hash(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return h >>> 0;
}

/** The card's signature. Cards added later get a stable derived one until hand-tuned above. */
export function getMoveSpec(card: Pick<Card, "id" | "name" | "type" | "color">): MoveSpec {
  const known = MOVES[card.id];
  if (known) return known;
  const h = hash(card.id);
  const options = FALLBACK_BY_TYPE[card.type];
  return {
    pattern: options[h % options.length],
    color: card.color,
    accent: "#ffffff",
    angle: (h % 7) * 15 - 45,
    count: 3 + (h % 9),
    callout: card.name.toUpperCase(),
  };
}

export function hasHandTunedMove(cardId: string): boolean {
  return cardId in MOVES;
}

// ── Ultimate finishers ───────────────────────────────────────────────────────
// Each ultimate layers two signatures in the character's colour, played full
// screen on the slot where the ultimate fires.

type UltimateEffect = NonNullable<Character["ultimate"]>["effect"];

export function getUltimateLayers(effect: UltimateEffect, color: string): MoveSpec[] {
  const base = { color, accent: "#ffffff" };
  switch (effect) {
    case "guaranteed_crit": // Kaira — Blinding Flash
      return [
        { ...base, pattern: "burst", angle: 0, count: 32, tempo: 0.8, callout: "" },
        { ...base, pattern: "ripple", angle: 0, count: 4, tempo: 0.7, callout: "" },
      ];
    case "double_knock": // Kenji — Blade Storm
      return [
        { ...base, pattern: "slash", angle: 40, count: 3, tempo: 0.8, callout: "" },
        { ...base, pattern: "slash", angle: -40, count: 3, tempo: 0.8, reverse: true, callout: "" },
      ];
    case "full_dodge": // Riven — Phase Shift
      return [
        { ...base, pattern: "glitch", angle: 0, count: 14, tempo: 1.1, callout: "" },
        { ...base, pattern: "dash", angle: 180, count: 8, callout: "" },
      ];
    case "drain_debuff": // Zane — Seismic Slam
      return [
        { ...base, pattern: "collapse", angle: 0, count: 6, tempo: 0.9, callout: "" },
        { ...base, pattern: "shatter", angle: 0, count: 20, tempo: 1.2, callout: "" },
      ];
    case "priority_surge": // Elara — Void Surge
      return [
        { ...base, pattern: "vortex", angle: 0, count: 6, tempo: 0.9, callout: "" },
        { ...base, pattern: "spear", angle: 0, count: 5, tempo: 0.7, callout: "" },
      ];
  }
}
