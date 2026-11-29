"use client";

import { playTouchTone } from "../lib/touchAudio";

const root = "/portrait/sounds/";
const tracks = {
  welcome: { file: "/Sounds/sfx/welcome-anime-v1.mp3", level: .32 },
  arena: { file: "arena-pulse.mp3", level: .28 },
};
type Track = keyof typeof tracks;
const fighters = new Set(["kaira", "kenji", "riven", "zane", "elara"]);
// A single unlocked Web Audio context keeps delayed/live opponent reveals
// usable on mobile. Only packaged assets play; there are no runtime TTS calls.
export class ArenaAudio {
  private context: AudioContext | null = null;
  private master: GainNode | null = null;
  private unlocked = false;
  private wantedTrack: Track | null = null;
  private playingTrack: Track | null = null;
  private buffers = new Map<string, Promise<AudioBuffer>>();
  private music: AudioBufferSourceNode | null = null;
  private musicGain: GainNode | null = null;
  private voices = new Set<AudioBufferSourceNode>();
  private generation = 0;
  private musicGeneration = 0;
  private volume = 1;
  private voiceUntil = 0;

  private prepare() {
    try {
      if (this.context) return;
      const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!Ctor) return;
      this.context = new Ctor();
      this.master = this.context.createGain();
      this.master.gain.value = this.volume;
      this.master.connect(this.context.destination);
    } catch { /* The visual game works even when audio is unavailable. */ }
  }

  unlock() {
    this.prepare();
    this.unlocked = true;
    if (this.context?.state === "suspended") void this.context.resume().catch(() => {});
    if (this.wantedTrack) void this.startMusic(this.wantedTrack);
  }

  setHidden(hidden: boolean) {
    if (!this.context || !this.unlocked) return;
    if (hidden) { this.stopVoice(); void this.context.suspend().catch(() => {}); }
    else void this.context.resume().catch(() => {});
  }

  tap() {
    if (this.context && this.master && this.volume && !document.hidden) playTouchTone(this.context, this.master);
  }

  // Return cancellation immediately, including while the file is still loading.
  clash() {
    let cancelled = false;
    let source: AudioBufferSourceNode | null = null;
    if (this.unlocked && this.volume && !document.hidden) {
      void this.buffer("/Sounds/sfx/clash.mp3").then(buffer => {
        if (cancelled || !this.context || !this.master || !this.volume || document.hidden) return;
        source = this.context.createBufferSource();
        const gain = this.context.createGain();
        source.buffer = buffer; gain.gain.value = .5;
        source.connect(gain); gain.connect(this.master);
        source.onended = () => { source?.disconnect(); gain.disconnect(); };
        source.start();
      }).catch(() => {});
    }
    return () => { cancelled = true; try { source?.stop(); } catch { /* Already ended. */ } };
  }

  private buffer(name: string) {
    if (!this.context) return Promise.reject(new Error("Audio needs a tap"));
    const context = this.context;
    let pending = this.buffers.get(name);
    if (!pending) {
      pending = fetch(name.startsWith("/") ? name : root + name).then(response => {
        if (!response.ok) throw new Error("Audio unavailable");
        return response.arrayBuffer();
      }).then(bytes => context.decodeAudioData(bytes)).catch(error => { this.buffers.delete(name); throw error; });
      this.buffers.set(name, pending);
    }
    return pending;
  }

  setVolume(volume: number) {
    this.volume = Number.isFinite(volume) ? Math.max(0, Math.min(1, volume)) : 1;
    if (this.master && this.context) this.master.gain.setTargetAtTime(this.volume, this.context.currentTime, .015);
  }

  setMusic(track: Track | null, immediate = false) {
    this.wantedTrack = track;
    if (!track) { this.stop(immediate); return; }
    this.prepare();
    if (this.unlocked) void this.startMusic(track);
    else void this.buffer(tracks[track].file).catch(() => {});
  }

  private async startMusic(track: Track) {
    if (!this.context || !this.master || !this.volume) return;
    const generation = ++this.musicGeneration;
    if (this.playingTrack === track) return;
    try {
      const buffer = await this.buffer(tracks[track].file);
      if (generation !== this.musicGeneration || !this.context || !this.master || !this.volume) return;
      this.fadeMusic();
      const context = this.context, source = context.createBufferSource(), gain = context.createGain();
      source.buffer = buffer; source.loop = true;
      source.connect(gain); gain.connect(this.master);
      gain.gain.setValueAtTime(0, context.currentTime);
      const speaking = this.voiceUntil > context.currentTime;
      gain.gain.linearRampToValueAtTime(speaking ? .12 : tracks[track].level, context.currentTime + .5);
      if (speaking) {
        gain.gain.setValueAtTime(.12, this.voiceUntil);
        gain.gain.linearRampToValueAtTime(tracks[track].level, this.voiceUntil + .3);
      }
      this.playingTrack = track;
      this.music = source; this.musicGain = gain; source.start();
      source.onended = () => { source.disconnect(); gain.disconnect(); };
    } catch { /* Missing music must not block fighter selection. */ }
  }

  stopVoice() {
    this.generation++;
    for (const source of this.voices) { try { source.stop(); } catch { /* Already ended. */ } }
    this.voices.clear();
    this.voiceUntil = 0;
    if (this.musicGain && this.context) {
      const gain = this.musicGain.gain, now = this.context.currentTime;
      gain.cancelScheduledValues(now);
      gain.setValueAtTime(gain.value, now);
      gain.linearRampToValueAtTime(this.playingTrack ? tracks[this.playingTrack].level : 0, now + .15);
    }
  }

  async announce(names: string[], delay = .12) {
    this.stopVoice();
    const generation = this.generation;
    const clips = names.filter(name => fighters.has(name) || name === "versus" || name === "choose");
    if (!this.context || !this.unlocked || !this.volume || !clips.length || document.hidden) return;
    try {
      const buffers = await Promise.all(clips.map(name => this.buffer(`voice-${name}.mp3`)));
      if (generation !== this.generation || !this.context || !this.master || !this.volume || document.hidden) return;
      const context = this.context;
      let at = context.currentTime + delay;
      for (const buffer of buffers) {
        const source = context.createBufferSource(), gain = context.createGain();
        source.buffer = buffer; gain.gain.value = .75;
        source.connect(gain); gain.connect(this.master); this.voices.add(source);
        source.onended = () => { this.voices.delete(source); source.disconnect(); gain.disconnect(); };
        source.start(at); at += buffer.duration + .16;
      }
      this.voiceUntil = at;
      if (this.musicGain) {
        const gain = this.musicGain.gain;
        gain.cancelScheduledValues(context.currentTime);
        gain.setValueAtTime(gain.value, context.currentTime);
        gain.linearRampToValueAtTime(.12, context.currentTime + .08);
        gain.setValueAtTime(.12, at);
        gain.linearRampToValueAtTime(this.playingTrack ? tracks[this.playingTrack].level : 0, at + .3);
      }
    } catch { /* Failed narration stays silent; never substitute a wrong name. */ }
  }

  stop(immediate = false) {
    this.wantedTrack = null;
    this.stopVoice(); this.musicGeneration++;
    this.fadeMusic(immediate);
  }

  private fadeMusic(immediate = false) {
    const source = this.music, gain = this.musicGain, context = this.context;
    this.music = null; this.musicGain = null; this.playingTrack = null;
    if (!source || !gain || !context) return;
    gain.gain.cancelScheduledValues(context.currentTime);
    gain.gain.setValueAtTime(immediate ? 0 : gain.gain.value, context.currentTime);
    gain.gain.linearRampToValueAtTime(0, context.currentTime + (immediate ? 0 : .22));
    try { source.stop(context.currentTime + (immediate ? 0 : .23)); } catch { /* Already stopped. */ }
  }
}

export const arenaAudio = new ArenaAudio();
