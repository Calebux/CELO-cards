"use client";

import { useEffect, useMemo, useState, type CSSProperties, type ReactNode } from "react";
import type { MoveSpec } from "../lib/cardMoves";

// Draws one card's move signature as an SVG overlay. The viewBox is centred on
// the origin and sliced to cover its container, so the same drawing works in
// the 1440×823 landscape cinematic and the portrait clash box.

const KEYFRAMES = `
@keyframes mvDraw   { 0% { stroke-dashoffset: 1; opacity: 1; } 55% { stroke-dashoffset: 0; opacity: 1; } 100% { stroke-dashoffset: 0; opacity: 0; } }
@keyframes mvBurst  { 0% { transform: scale(0.05); opacity: 1; } 70% { opacity: .85; } 100% { transform: scale(var(--mv-scale, 1.15)); opacity: 0; } }
@keyframes mvFlicker{ 0% { opacity: 0; } 10% { opacity: 1; } 25% { opacity: .15; } 38% { opacity: 1; } 70% { opacity: .9; } 100% { opacity: 0; } }
@keyframes mvFly    { 0% { transform: translate(0,0) rotate(0deg) scale(1); opacity: 1; } 100% { transform: translate(var(--dx), var(--dy)) rotate(var(--rot, 0deg)) scale(.4); opacity: 0; } }
@keyframes mvSpin   { 0% { transform: rotate(0deg) scale(.3); opacity: 0; } 25% { opacity: 1; } 100% { transform: rotate(var(--spin, 220deg)) scale(1.1); opacity: 0; } }
@keyframes mvCollapse { 0% { transform: scale(1.8); opacity: 0; } 30% { opacity: 1; } 100% { transform: scale(0); opacity: .2; } }
@keyframes mvPulse  { 0% { transform: scale(.4); opacity: 0; } 35% { transform: scale(1.06); opacity: 1; } 55% { transform: scale(1); } 85% { opacity: .9; } 100% { transform: scale(1.04); opacity: 0; } }
@keyframes mvGlitch { 0% { transform: translateX(0); opacity: 0; } 10% { transform: translateX(var(--dx)); opacity: 1; } 22% { transform: translateX(calc(var(--dx) * -0.6)); } 34% { transform: translateX(calc(var(--dx) * 0.3)); opacity: .4; } 46% { transform: translateX(calc(var(--dx) * -1.1)); opacity: 1; } 70% { transform: translateX(0); opacity: .8; } 100% { opacity: 0; } }
@keyframes mvDash   { 0% { transform: translateX(var(--from, -420px)); opacity: 0; } 15% { opacity: 1; } 100% { transform: translateX(var(--to, 420px)); opacity: 0; } }
@keyframes mvClose  { 0% { transform: translate(var(--dx), var(--dy)); opacity: 0; } 20% { opacity: 1; } 60% { transform: translate(0,0); opacity: 1; } 100% { transform: translate(0,0); opacity: 0; } }
@keyframes mvPop    { 0% { transform: scale(0); opacity: 0; } 40% { transform: scale(1.25); opacity: 1; } 75% { transform: scale(1); opacity: 1; } 100% { opacity: 0; } }
@keyframes mvRise   { 0% { transform: translate(0,0) scale(1); opacity: 0; } 15% { opacity: 1; } 100% { transform: translate(var(--dx), var(--dy)) scale(.2); opacity: 0; } }
@keyframes mvOrbit  { 0% { stroke-dashoffset: 0; opacity: 0; } 20% { opacity: 1; } 80% { opacity: 1; } 100% { stroke-dashoffset: var(--orbit, -400); opacity: 0; } }
.mv-fill { transform-box: fill-box; transform-origin: center; }
`;

function rng(seed: string) {
  let a = 0;
  for (let i = 0; i < seed.length; i++) a = (Math.imul(a ^ seed.charCodeAt(i), 2654435761) + i) >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

type Anim = { name: string; dur: number; delay?: number; ease?: string; vars?: Record<string, string | number> };

function anim({ name, dur, delay = 0, ease = "cubic-bezier(.2,.8,.3,1)", vars }: Anim, tempo: number, start: number): CSSProperties {
  const style: Record<string, string | number> = {
    animation: `${name} ${(dur * tempo).toFixed(3)}s ${ease} ${(start + delay * tempo).toFixed(3)}s both`,
  };
  if (vars) for (const [k, v] of Object.entries(vars)) style[k] = v;
  return style as CSSProperties;
}

function renderPattern(spec: MoveSpec, seed: string, start: number): ReactNode {
  const r = rng(`${seed}:${spec.pattern}:${spec.angle}:${spec.count}`);
  const t = spec.tempo ?? 1;
  const { color, accent, count, angle } = spec;
  const dir = spec.reverse ? -1 : 1;
  const glow = { filter: `drop-shadow(0 0 10px ${color})` };
  const n = Math.max(1, Math.round(count));

  switch (spec.pattern) {
    case "slash":
      return <g transform={`rotate(${angle})`}>{Array.from({ length: n }, (_, i) => {
        const y = (i - (n - 1) / 2) * 46;
        const tilt = (i - (n - 1) / 2) * 5;
        const d = dir > 0 ? `M -560 ${y + 30} Q 0 ${y - 40} 560 ${y - 30}` : `M 560 ${y + 30} Q 0 ${y - 40} -560 ${y - 30}`;
        return <g key={i} transform={`rotate(${tilt})`}>
          <path d={d} pathLength={1} stroke={color} strokeWidth={16} strokeLinecap="round" fill="none" strokeDasharray="1" style={{ ...glow, ...anim({ name: "mvDraw", dur: 0.55, delay: i * 0.09 }, t, start) }} />
          <path d={d} pathLength={1} stroke={accent} strokeWidth={4} strokeLinecap="round" fill="none" strokeDasharray="1" style={anim({ name: "mvDraw", dur: 0.55, delay: i * 0.09 + 0.02 }, t, start)} />
        </g>;
      })}</g>;

    case "burst":
      return <g>
        <circle r={110} fill={accent} opacity={0.9} style={anim({ name: "mvBurst", dur: 0.5, vars: { "--mv-scale": 1.6 } }, t, start)} />
        {Array.from({ length: n }, (_, i) => {
          const a = (i / n) * 360 + r() * (180 / n);
          const len = 240 + r() * 200;
          return <g key={i} transform={`rotate(${a})`}>
            <line x1={60} y1={0} x2={60 + len} y2={0} stroke={i % 3 === 0 ? accent : color} strokeWidth={i % 2 ? 5 : 9} strokeLinecap="round"
              style={{ ...glow, ...anim({ name: "mvBurst", dur: 0.7, delay: 0.04 + r() * 0.08, vars: { "--mv-scale": 1.25 } }, t, start) }} />
          </g>;
        })}
      </g>;

    case "bolt":
      return <g transform={`rotate(${angle})`}>{Array.from({ length: n }, (_, i) => {
        const x0 = (i - (n - 1) / 2) * 150;
        const pts: string[] = [];
        for (let k = 0; k <= 10; k++) pts.push(`${(x0 + (k === 0 || k === 10 ? 0 : (r() - 0.5) * 110)).toFixed(0)},${-420 + k * 84}`);
        const p = pts.join(" ");
        const delay = i * 0.08 + r() * 0.05;
        return <g key={i}>
          <polyline points={p} stroke={color} strokeWidth={22} strokeOpacity={0.35} fill="none" strokeLinejoin="round" style={anim({ name: "mvFlicker", dur: 0.7, delay, ease: "linear" }, t, start)} />
          <polyline points={p} stroke={accent} strokeWidth={6} fill="none" strokeLinejoin="round" style={{ ...glow, ...anim({ name: "mvFlicker", dur: 0.7, delay, ease: "linear" }, t, start) }} />
        </g>;
      })}</g>;

    case "dome": {
      const poly = (radius: number, rot: number) => Array.from({ length: n }, (_, i) => {
        const a = ((i / n) * 360 + rot) * Math.PI / 180;
        return `${(Math.cos(a) * radius).toFixed(1)},${(Math.sin(a) * radius).toFixed(1)}`;
      }).join(" ");
      return <g>
        <polygon points={poly(230, -90)} fill={color} fillOpacity={0.14} stroke={color} strokeWidth={10} style={{ ...glow, ...anim({ name: "mvPulse", dur: 1.1 }, t, start) }} />
        <polygon points={poly(180, -90 + 180 / n)} fill="none" stroke={accent} strokeWidth={4} style={anim({ name: "mvPulse", dur: 1.1, delay: 0.12 }, t, start)} />
        {Array.from({ length: n }, (_, i) => {
          const a = ((i / n) * 360 - 90) * Math.PI / 180;
          return <circle key={i} cx={Math.cos(a) * 230} cy={Math.sin(a) * 230} r={9} fill={accent} className="mv-fill" style={anim({ name: "mvPop", dur: 0.8, delay: 0.15 + i * 0.04 }, t, start)} />;
        })}
      </g>;
    }

    case "vortex":
      return <g>{Array.from({ length: n }, (_, i) => {
        const pts: string[] = [];
        for (let k = 0; k <= 40; k++) {
          const s = k / 40;
          const rad = 18 + s * 330;
          const th = s * Math.PI * 2.3 * dir + (i / n) * Math.PI * 2;
          pts.push(`${(Math.cos(th) * rad).toFixed(1)},${(Math.sin(th) * rad).toFixed(1)}`);
        }
        return <polyline key={i} points={pts.join(" ")} fill="none" stroke={i % 2 ? accent : color} strokeWidth={i % 2 ? 4 : 10} strokeLinecap="round"
          style={{ ...glow, ...anim({ name: "mvSpin", dur: 1.1, delay: i * 0.05, vars: { "--spin": `${-260 * dir}deg` } }, t, start) }} />;
      })}</g>;

    case "shatter":
      return <g>
        <circle r={70} fill={accent} style={anim({ name: "mvBurst", dur: 0.45, vars: { "--mv-scale": 2 } }, t, start)} />
        {Array.from({ length: n }, (_, i) => {
          const a = (i / n) * Math.PI * 2 + r() * 0.5;
          const size = 26 + r() * 46;
          const p = `0,${-size} ${(size * (0.5 + r() * 0.5)).toFixed(0)},${(size * 0.6).toFixed(0)} ${(-size * (0.4 + r() * 0.5)).toFixed(0)},${(size * 0.4).toFixed(0)}`;
          const dist = 280 + r() * 260;
          return <polygon key={i} points={p} fill={i % 3 ? color : accent} stroke={accent} strokeWidth={2} className="mv-fill"
            style={{ ...glow, ...anim({ name: "mvFly", dur: 0.9, delay: 0.06 + r() * 0.1, ease: "cubic-bezier(.1,.9,.3,1)", vars: { "--dx": `${(Math.cos(a) * dist).toFixed(0)}px`, "--dy": `${(Math.sin(a) * dist).toFixed(0)}px`, "--rot": `${((r() - 0.5) * 540).toFixed(0)}deg` } }, t, start) }} />;
        })}
      </g>;

    case "dash":
      return <g transform={`rotate(${angle})`}>{Array.from({ length: n }, (_, i) => {
        const y = (r() - 0.5) * 320;
        const len = 180 + r() * 320;
        const from = dir > 0 ? -620 : 620;
        return <rect key={i} x={-len / 2} y={y} width={len} height={4 + r() * 10} rx={6} fill={i % 2 ? accent : color} opacity={0.4 + (i / n) * 0.6}
          style={{ ...glow, ...anim({ name: "mvDash", dur: 0.6, delay: i * 0.05, ease: "cubic-bezier(.5,0,.2,1)", vars: { "--from": `${from}px`, "--to": `${-from}px` } }, t, start) }} />;
      })}</g>;

    case "chains":
      return <g>
        {Array.from({ length: n }, (_, i) => {
          const a = (i / n) * 360 + angle + r() * 20;
          return <g key={i} transform={`rotate(${a})`}>{Array.from({ length: 9 }, (_, k) => (
            <ellipse key={k} cx={520 - k * 52} cy={0} rx={22} ry={11} fill="none" stroke={k % 2 ? accent : color} strokeWidth={6} className="mv-fill"
              style={{ ...glow, ...anim({ name: "mvPop", dur: 0.9, delay: i * 0.05 + k * 0.045 }, t, start) }} />
          ))}</g>;
        })}
        <circle r={70} fill="none" stroke={color} strokeWidth={12} style={{ ...glow, ...anim({ name: "mvPulse", dur: 0.8, delay: 0.45 }, t, start) }} />
      </g>;

    case "flames":
      return <g>
        <ellipse cx={0} cy={260} rx={460} ry={90} fill={color} opacity={0.35} style={anim({ name: "mvPulse", dur: 1.2 }, t, start)} />
        {Array.from({ length: n }, (_, i) => {
          const x = (r() - 0.5) * 760;
          const size = 6 + r() * 16;
          return <circle key={i} cx={x} cy={240 + r() * 60} r={size} fill={i % 3 === 0 ? accent : color} className="mv-fill"
            style={{ ...glow, ...anim({ name: "mvRise", dur: 0.9 + r() * 0.4, delay: r() * 0.4, ease: "cubic-bezier(.3,.6,.4,1)", vars: { "--dx": `${((r() - 0.5) * 160).toFixed(0)}px`, "--dy": `${(-320 - r() * 260).toFixed(0)}px` } }, t, start) }} />;
        })}
      </g>;

    case "collapse":
      return <g>
        {Array.from({ length: n }, (_, i) => (
          <circle key={i} r={140 + i * 85} fill="none" stroke={i % 2 ? accent : color} strokeWidth={i % 2 ? 4 : 10} strokeDasharray={i % 2 ? "14 18" : undefined}
            style={{ ...glow, ...anim({ name: "mvCollapse", dur: 1, delay: i * 0.07, ease: "cubic-bezier(.6,0,.4,1)" }, t, start) }} />
        ))}
        <circle r={48} fill="#000" stroke={color} strokeWidth={6} style={anim({ name: "mvPulse", dur: 1, delay: 0.5 }, t, start)} />
      </g>;

    case "glitch":
      return <g transform={`rotate(${angle})`}>{Array.from({ length: n }, (_, i) => {
        const y = (r() - 0.5) * 520;
        const w = 220 + r() * 700;
        const h = 6 + r() * 34;
        const x = (r() - 0.5) * 400 - w / 2;
        return <rect key={i} x={x} y={y} width={w} height={h} fill={i % 3 === 0 ? accent : color} opacity={0.75}
          style={anim({ name: "mvGlitch", dur: 0.8, delay: r() * 0.25, ease: "steps(6, end)", vars: { "--dx": `${((r() - 0.5) * 120).toFixed(0)}px` } }, t, start)} />;
      })}</g>;

    case "spear":
      return <g transform={`rotate(${angle})`}>
        {Array.from({ length: Math.max(0, n - 1) }, (_, i) => {
          const y = (i % 2 ? 1 : -1) * (18 + i * 14);
          return <rect key={i} x={-300} y={y} width={600} height={3} fill={accent} opacity={0.7}
            style={anim({ name: "mvDash", dur: 0.4, delay: 0.02 * i, ease: "cubic-bezier(.7,0,.3,1)", vars: { "--from": "-900px", "--to": "900px" } }, t, start)} />;
        })}
        <polygon points="-460,-10 380,-10 470,0 380,10 -460,10" fill={color} stroke={accent} strokeWidth={3}
          style={{ ...glow, ...anim({ name: "mvDash", dur: 0.45, ease: "cubic-bezier(.7,0,.3,1)", vars: { "--from": "-900px", "--to": "700px" } }, t, start) }} />
        <circle r={90} fill="none" stroke={accent} strokeWidth={8} style={anim({ name: "mvBurst", dur: 0.6, delay: 0.22, vars: { "--mv-scale": 2.4 } }, t, start)} />
      </g>;

    case "fang": {
      const teeth = (top: boolean) => Array.from({ length: n }, (_, i) => {
        const w = 640 / n;
        const x = -320 + i * w;
        return top ? `${x},-40 ${x + w / 2},40 ${x + w},-40` : `${x},40 ${x + w / 2},-40 ${x + w},40`;
      }).join(" ");
      return <g>
        <polyline points={teeth(true)} fill="none" stroke={color} strokeWidth={10} strokeLinejoin="round"
          style={{ ...glow, ...anim({ name: "mvClose", dur: 0.7, vars: { "--dx": "0px", "--dy": "-260px" } }, t, start) }} />
        <polyline points={teeth(false)} fill="none" stroke={accent} strokeWidth={10} strokeLinejoin="round"
          style={{ ...glow, ...anim({ name: "mvClose", dur: 0.7, vars: { "--dx": "0px", "--dy": "260px" } }, t, start) }} />
        <circle r={60} fill={accent} style={anim({ name: "mvBurst", dur: 0.5, delay: 0.4, vars: { "--mv-scale": 2.2 } }, t, start)} />
      </g>;
    }

    case "ripple":
      return <g>{Array.from({ length: n }, (_, i) => (
        <circle key={i} r={110} fill="none" stroke={i % 2 ? accent : color} strokeWidth={i % 2 ? 4 : 9}
          style={{ ...glow, ...anim({ name: "mvBurst", dur: 1, delay: i * (0.6 / n), ease: "cubic-bezier(.2,.6,.4,1)", vars: { "--mv-scale": 3.4 } }, t, start) }} />
      ))}</g>;

    case "halo":
      return <g>{Array.from({ length: n }, (_, i) => (
        <g key={i} transform={`rotate(${angle + (i * 180) / n})`}>
          <ellipse rx={250} ry={70} fill="none" stroke={i % 2 ? accent : color} strokeWidth={8} strokeDasharray="60 26"
            style={{ ...glow, ...anim({ name: "mvOrbit", dur: 1.2, delay: i * 0.08, ease: "linear", vars: { "--orbit": dir * -520 } }, t, start) }} />
        </g>
      ))}<circle r={36} fill={accent} style={anim({ name: "mvPop", dur: 1, delay: 0.1 }, t, start)} /></g>;

    case "box":
      return <g>{Array.from({ length: n }, (_, i) => {
        const half = 120 + i * 60;
        const from = 340;
        const sides: [number, number, number, number, string, string][] = [
          [-half, -half, half, -half, "0px", `${-from}px`],
          [half, -half, half, half, `${from}px`, "0px"],
          [half, half, -half, half, "0px", `${from}px`],
          [-half, half, -half, -half, `${-from}px`, "0px"],
        ];
        return <g key={i}>{sides.map(([x1, y1, x2, y2, dx, dy], k) => (
          <line key={k} x1={x1} y1={y1} x2={x2} y2={y2} stroke={(i + k) % 2 ? accent : color} strokeWidth={i === 0 ? 12 : 6} strokeLinecap="square"
            style={{ ...glow, ...anim({ name: "mvClose", dur: 0.8, delay: i * 0.08 + k * 0.03, vars: { "--dx": dx, "--dy": dy } }, t, start) }} />
        ))}</g>;
      })}</g>;
  }
}

function usePrefersReducedMotion(): boolean {
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    const media = window.matchMedia("(prefers-reduced-motion: reduce)");
    const sync = () => setReduced(media.matches);
    sync();
    media.addEventListener("change", sync);
    return () => media.removeEventListener("change", sync);
  }, []);
  return reduced;
}

export function MoveSignature({ specs, seed, delay = 0, opacity = 1, style }: {
  specs: MoveSpec[];
  /** Usually the card id: keeps the random layout stable per card. */
  seed: string;
  /** Seconds before the signature starts. */
  delay?: number;
  opacity?: number;
  style?: CSSProperties;
}) {
  const reduced = usePrefersReducedMotion();
  const drawn = useMemo(() => specs.map((spec, i) => <g key={i}>{renderPattern(spec, `${seed}:${i}`, delay)}</g>), [specs, seed, delay]);
  if (reduced || specs.length === 0) return null;
  return (
    <svg viewBox="-500 -300 1000 600" preserveAspectRatio="xMidYMid slice" aria-hidden="true"
      style={{ position: "absolute", inset: 0, width: "100%", height: "100%", pointerEvents: "none", overflow: "hidden", opacity, mixBlendMode: "screen", ...style }}>
      <style>{KEYFRAMES}</style>
      {drawn}
    </svg>
  );
}
