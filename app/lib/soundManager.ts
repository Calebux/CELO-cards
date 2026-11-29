// ── Sound Manager ─────────────────────────────────────────────────────────────
// One Web Audio graph for the whole landscape game:
//
//   sfx ──────────────┐
//   music ── duck ────┴── master (volume / mute) ── speakers
//
// Why Web Audio rather than <audio> elements:
//   • iOS ignores HTMLAudioElement.volume, so "background at 30%" played at full
//     volume over everything. Gain nodes work everywhere.
//   • Decoded buffers start instantly; cloned <audio> taps lagged on mobile.
//   • Music can be ducked under the big moments (clash, round end) and
//     crossfaded between the menu theme and the battle bed.
//
// Browsers (and the MiniPay WebView) only allow audio after a user gesture, so
// nothing plays until the first tap; a requested track starts on that tap.
// The portrait app has its own Web Audio engine (portrait/arenaAudio.ts) and
// shares only the saved preferences ("ao-sound") with this one.

import { isAudibleControl, playTouchTone } from "./touchAudio";

export type SoundName =
    | "intro"
    | "clash"
    | "click"
    | "tap"
    | "gameOver"
    | "roundEnd"
    | "matchFound";

export type MusicTrack = "theme" | "battle";

type Sfx = { src: string; gain: number; duck?: { to: number; hold: number } };

// Trimmed, small assets in /Sounds/sfx (cut from the originals in /Sounds):
// the old click file was eight clicks in a row, and the old round-end sound was
// a 31-second track that stacked on top of the battle music every round.
// "tap" and "click" have no file: they are synthesized in touchAudio.ts.
const SFX: Record<Exclude<SoundName, "tap" | "click">, Sfx> = {
    intro:      { src: "/Sounds/sfx/match-found.mp3", gain: 0.7 },
    clash:      { src: "/Sounds/sfx/clash.mp3",       gain: 0.75, duck: { to: 0.35, hold: 1.6 } },
    roundEnd:   { src: "/Sounds/sfx/round-end.mp3",   gain: 0.6,  duck: { to: 0.25, hold: 2.6 } },
    gameOver:   { src: "/Sounds/sfx/game-over.mp3",   gain: 0.7,  duck: { to: 0.2,  hold: 1.6 } },
    matchFound: { src: "/Sounds/sfx/match-found.mp3", gain: 0.7,  duck: { to: 0.5,  hold: 0.6 } },
};

const MUSIC: Record<MusicTrack, { src: string; gain: number }> = {
    // The opening theme: landing and menus.
    theme:  { src: "/Sounds/sfx/welcome-anime-v1.mp3", gain: 0.32 },
    // A tight loop under combat, low enough that clashes and banners read.
    battle: { src: "/Sounds/sfx/battle.mp3", gain: 0.2 },
};

const CROSSFADE_S = 0.9;

let _muted = false;
let _volume = 1.0; // 0–1

if (typeof window !== "undefined") {
    try {
        const saved = localStorage.getItem("ao-sound");
        if (saved) {
            const prefs = JSON.parse(saved) as { muted?: boolean; volume?: number };
            if (typeof prefs.muted === "boolean") _muted = prefs.muted;
            if (typeof prefs.volume === "number") _volume = Math.max(0, Math.min(1, prefs.volume));
        }
    } catch { /* ignore */ }
}

function _saveSoundPrefs() {
    try { localStorage.setItem("ao-sound", JSON.stringify({ muted: _muted, volume: _volume })); } catch { /* ignore */ }
}

// ── Audio graph ───────────────────────────────────────────────────────────────

let ctx: AudioContext | null = null;
let master: GainNode | null = null;
let musicBus: GainNode | null = null;
let duckGain: GainNode | null = null;
let sfxBus: GainNode | null = null;
const buffers = new Map<string, Promise<AudioBuffer>>();

let _unlocked = false;
let _wantedTrack: MusicTrack | null = null;
let _playing: { track: MusicTrack; source: AudioBufferSourceNode; gain: GainNode } | null = null;
let _musicGeneration = 0;
let _lastTapAt = -Infinity;

function masterLevel() { return _muted ? 0 : _volume; }

function ensureGraph(): AudioContext | null {
    if (ctx) return ctx;
    if (typeof window === "undefined") return null;
    const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) return null;
    try {
        ctx = new Ctor();
        master = ctx.createGain();
        master.gain.value = masterLevel();
        master.connect(ctx.destination);
        musicBus = ctx.createGain();
        duckGain = ctx.createGain();
        musicBus.connect(duckGain);
        duckGain.connect(master);
        sfxBus = ctx.createGain();
        sfxBus.connect(master);
    } catch {
        ctx = null;
    }
    return ctx;
}

function loadBuffer(src: string): Promise<AudioBuffer> {
    const context = ensureGraph();
    if (!context) return Promise.reject(new Error("No audio"));
    let pending = buffers.get(src);
    if (!pending) {
        pending = fetch(src)
            .then((r) => { if (!r.ok) throw new Error(`Audio ${r.status}`); return r.arrayBuffer(); })
            .then((bytes) => context.decodeAudioData(bytes))
            .catch((e) => { buffers.delete(src); throw e; });
        buffers.set(src, pending);
    }
    return pending;
}

// ── Unlock on first user interaction ──────────────────────────────────────────

function onFirstInteraction() {
    const context = ensureGraph();
    if (context?.state === "suspended") void context.resume().catch(() => {});
    if (_unlocked) return;
    _unlocked = true;
    // Lock to landscape for more screen real estate on mobile / MiniPay
    // (screen.orientation.lock is not in older TS DOM types, cast needed)
    const orient = typeof screen !== "undefined"
        ? (screen.orientation as { lock?: (t: string) => Promise<void> } | undefined)
        : undefined;
    orient?.lock?.("landscape").catch(() => {/* iOS/desktop — silently ignore */});
    if (_wantedTrack && !_muted) void _startTrack(_wantedTrack);
}

if (typeof window !== "undefined") {
    // Silence when the game is backgrounded (a phone call, switching apps) and
    // pick up where it was on return.
    document.addEventListener("visibilitychange", () => {
        if (!ctx || !_unlocked) return;
        if (document.hidden) void ctx.suspend().catch(() => {});
        else void ctx.resume().catch(() => {});
    });
}

// ── Public API ────────────────────────────────────────────────────────────────

export function isMuted() { return _muted; }
export function getVolume() { return _volume; }

function applyMaster() {
    if (ctx && master) master.gain.setTargetAtTime(masterLevel(), ctx.currentTime, 0.03);
    // Music is never fetched while muted, so unmuting has to start it.
    if (!_muted && _unlocked && _wantedTrack && !_playing) void _startTrack(_wantedTrack);
}

export function setMuted(muted: boolean) {
    _muted = muted;
    applyMaster();
    _saveSoundPrefs();
    if (typeof window !== "undefined") {
        window.dispatchEvent(new CustomEvent("ao-mute-change", { detail: { muted } }));
        window.dispatchEvent(new CustomEvent("ao-sound-change", { detail: { muted: _muted, volume: _volume } }));
    }
}

export function setVolume(v: number) {
    _volume = Math.max(0, Math.min(1, v));
    applyMaster();
    _saveSoundPrefs();
    if (typeof window !== "undefined") {
        window.dispatchEvent(new CustomEvent("ao-sound-change", { detail: { muted: _muted, volume: _volume } }));
    }
}

// Keep in step with changes made from another tab or the portrait app.
if (typeof window !== "undefined") {
    const sync = () => {
        try {
            const prefs = JSON.parse(localStorage.getItem("ao-sound") ?? "{}") as { muted?: boolean; volume?: number };
            if (typeof prefs.muted === "boolean") _muted = prefs.muted;
            if (typeof prefs.volume === "number" && Number.isFinite(prefs.volume)) _volume = Math.max(0, Math.min(1, prefs.volume));
            applyMaster();
        } catch { /* ignore */ }
    };
    window.addEventListener("storage", (e) => { if (e.key === "ao-sound") sync(); });
    window.addEventListener("ao-sound-change", sync);
}

function duckMusic(to: number, hold: number) {
    if (!ctx || !duckGain) return;
    const t = ctx.currentTime;
    const g = duckGain.gain;
    g.cancelScheduledValues(t);
    g.setValueAtTime(g.value, t);
    g.linearRampToValueAtTime(to, t + 0.08);
    g.setValueAtTime(to, t + hold);
    g.linearRampToValueAtTime(1, t + hold + 0.6);
}

export function playSound(name: SoundName) {
    if (_muted || _volume === 0 || (typeof document !== "undefined" && document.hidden)) return;
    // A button that also calls playSound("click") would double up with the
    // global tap sound; the explicit call wins only if no tap just played.
    if (name === "click" && performance.now() - _lastTapAt < 700) return;
    if (name === "tap") _lastTapAt = performance.now();
    const context = ensureGraph();
    if (!context || !sfxBus) return;
    if (context.state === "suspended") void context.resume().catch(() => {});
    if (name === "tap" || name === "click") {
        playTouchTone(context, sfxBus);
        return;
    }
    const sfx = SFX[name];
    void loadBuffer(sfx.src).then((buffer) => {
        if (!ctx || !sfxBus || _muted || !_volume || document.hidden) return;
        const source = ctx.createBufferSource();
        const gain = ctx.createGain();
        source.buffer = buffer;
        gain.gain.value = sfx.gain;
        source.connect(gain);
        gain.connect(sfxBus);
        source.onended = () => { source.disconnect(); gain.disconnect(); };
        source.start();
        if (sfx.duck) duckMusic(sfx.duck.to, sfx.duck.hold);
    }).catch(() => {});
}

async function _startTrack(track: MusicTrack) {
    const context = ensureGraph();
    if (!context || !musicBus) return;
    const generation = ++_musicGeneration;
    if (_playing?.track === track) return;
    let buffer: AudioBuffer;
    try { buffer = await loadBuffer(MUSIC[track].src); } catch { return; }
    // A newer request (or a stop) arrived while this one was loading.
    if (generation !== _musicGeneration || !ctx || !musicBus) return;
    const t = ctx.currentTime;
    if (_playing) {
        const old = _playing;
        old.gain.gain.cancelScheduledValues(t);
        old.gain.gain.setValueAtTime(old.gain.gain.value, t);
        old.gain.gain.linearRampToValueAtTime(0, t + CROSSFADE_S);
        old.source.stop(t + CROSSFADE_S + 0.05);
    }
    const source = ctx.createBufferSource();
    const gain = ctx.createGain();
    source.buffer = buffer;
    source.loop = true;
    gain.gain.setValueAtTime(0, t);
    gain.gain.linearRampToValueAtTime(MUSIC[track].gain, t + CROSSFADE_S);
    source.connect(gain);
    gain.connect(musicBus);
    source.onended = () => { source.disconnect(); gain.disconnect(); };
    source.start(t);
    _playing = { track, source, gain };
}

/**
 * Crossfades to `track`, or fades music out with null. Safe to call before the
 * first tap: the track starts on it.
 */
export function setMusic(track: MusicTrack | null) {
    _wantedTrack = track;
    if (!track) {
        _musicGeneration++;
        if (_playing && ctx) {
            const old = _playing;
            const t = ctx.currentTime;
            old.gain.gain.cancelScheduledValues(t);
            old.gain.gain.setValueAtTime(old.gain.gain.value, t);
            old.gain.gain.linearRampToValueAtTime(0, t + 0.6);
            old.source.stop(t + 0.65);
        }
        _playing = null;
        return;
    }
    // Nothing is fetched before the first tap or while muted: the theme is the
    // largest file in the game and many players (MiniPay, mobile data, sound
    // off) would download it for nothing. onFirstInteraction / unmuting start it.
    if (_unlocked && !_muted) void _startTrack(track);
}

export function currentMusic(): MusicTrack | null { return _wantedTrack; }

// Kept for existing callers: the battle bed under combat.
export function startBgMusic() { setMusic("battle"); }
export function stopBgMusic() { setMusic(null); }

// ── Tap sounds ────────────────────────────────────────────────────────────────
// Every interactive element gets a tap, without wiring each button by hand.
// Opt out with data-silent on the element or any ancestor.

let _tapsInstalled = false;
export function installTapSounds() {
    if (_tapsInstalled || typeof window === "undefined") return;
    _tapsInstalled = true;
    let labelControl: HTMLElement | null = null;
    const pointer = (event: PointerEvent) => {
        if (event.button !== 0 || !event.isPrimary) return;
        labelControl = event.target instanceof Element ? event.target.closest("label")?.control ?? null : null;
        onFirstInteraction();
        if (isAudibleControl(event.target)) playSound("tap");
    };
    const click = (event: MouseEvent) => {
        // Mobile browsers may grant activation only when the touch is released.
        // Retry resume here even though pointerdown already scheduled the cue.
        onFirstInteraction();
        // Keyboard / assistive activation has no pointerdown. Avoid replaying
        // the pointer cue or a label's forwarded checkbox click.
        if (event.detail !== 0 || (event.target === labelControl && performance.now() - _lastTapAt < 700)) return;
        if (isAudibleControl(event.target)) playSound("tap");
    };
    window.addEventListener("pointerdown", pointer, { capture: true, passive: true });
    window.addEventListener("click", click, true);
    window.addEventListener("keydown", onFirstInteraction, true);
    return () => {
        _tapsInstalled = false;
        window.removeEventListener("pointerdown", pointer, true);
        window.removeEventListener("click", click, true);
        window.removeEventListener("keydown", onFirstInteraction, true);
    };
}
