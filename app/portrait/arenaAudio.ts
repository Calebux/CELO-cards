"use client";

const root = "/portrait/sounds/";
const fighters = new Set(["kaira", "kenji", "riven", "zane", "elara"]);
// A single unlocked Web Audio context keeps delayed/live opponent reveals
// usable on mobile. Only packaged assets play; there are no runtime TTS calls.
export class ArenaAudio {
  private context: AudioContext | null = null;
  private buffers = new Map<string, Promise<AudioBuffer>>();
  private music: AudioBufferSourceNode | null = null;
  private musicGain: GainNode | null = null;
  private voices = new Set<AudioBufferSourceNode>();
  private generation = 0;
  private musicGeneration = 0;
  private volume = 1;
  private voiceUntil = 0;

  unlock() {
    try {
      this.context ??= new AudioContext();
      if (this.context.state === "suspended") void this.context.resume().catch(() => {});
    } catch { /* The visual game works even when audio is unavailable. */ }
  }

  private buffer(name: string) {
    if (!this.context) return Promise.reject(new Error("Audio needs a tap"));
    const context = this.context;
    let pending = this.buffers.get(name);
    if (!pending) {
      pending = fetch(root + name).then(response => {
        if (!response.ok) throw new Error("Audio unavailable");
        return response.arrayBuffer();
      }).then(bytes => context.decodeAudioData(bytes)).catch(error => { this.buffers.delete(name); throw error; });
      this.buffers.set(name, pending);
    }
    return pending;
  }

  setVolume(volume: number) { this.volume = Math.max(0, Math.min(1, volume)); }

  async startMusic() {
    if (!this.context || this.music || !this.volume) return;
    const generation = ++this.musicGeneration;
    try {
      const buffer = await this.buffer("arena-pulse.mp3");
      if (generation !== this.musicGeneration || !this.context) return;
      const context = this.context, source = context.createBufferSource(), gain = context.createGain();
      source.buffer = buffer; source.loop = true;
      source.connect(gain); gain.connect(context.destination);
      gain.gain.setValueAtTime(0, context.currentTime);
      const speaking = this.voiceUntil > context.currentTime;
      gain.gain.linearRampToValueAtTime((speaking ? .14 : .28) * this.volume, context.currentTime + .35);
      if (speaking) {
        gain.gain.setValueAtTime(.14 * this.volume, this.voiceUntil);
        gain.gain.linearRampToValueAtTime(.28 * this.volume, this.voiceUntil + .3);
      }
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
      gain.linearRampToValueAtTime(.28 * this.volume, now + .15);
    }
  }

  async announce(names: string[], delay = .12) {
    this.stopVoice();
    const generation = this.generation;
    const clips = names.filter(name => fighters.has(name) || name === "versus" || name === "choose");
    if (!this.context || !this.volume || !clips.length) return;
    try {
      const buffers = await Promise.all(clips.map(name => this.buffer(`voice-${name}.mp3`)));
      if (generation !== this.generation || !this.context) return;
      const context = this.context;
      let at = context.currentTime + delay;
      for (const buffer of buffers) {
        const source = context.createBufferSource(), gain = context.createGain();
        source.buffer = buffer; gain.gain.value = .75 * this.volume;
        source.connect(gain); gain.connect(context.destination); this.voices.add(source);
        source.onended = () => { this.voices.delete(source); source.disconnect(); gain.disconnect(); };
        source.start(at); at += buffer.duration + .16;
      }
      this.voiceUntil = at;
      if (this.musicGain) {
        const gain = this.musicGain.gain;
        gain.cancelScheduledValues(context.currentTime);
        gain.setValueAtTime(gain.value, context.currentTime);
        gain.linearRampToValueAtTime(.14 * this.volume, context.currentTime + .08);
        gain.setValueAtTime(.14 * this.volume, at);
        gain.linearRampToValueAtTime(.28 * this.volume, at + .3);
      }
    } catch { /* Failed narration stays silent; never substitute a wrong name. */ }
  }

  stop(immediate = false) {
    this.stopVoice(); this.musicGeneration++;
    const source = this.music, gain = this.musicGain, context = this.context;
    this.music = null; this.musicGain = null;
    if (!source || !gain || !context) return;
    gain.gain.cancelScheduledValues(context.currentTime);
    gain.gain.setValueAtTime(immediate ? 0 : gain.gain.value, context.currentTime);
    gain.gain.linearRampToValueAtTime(0, context.currentTime + (immediate ? 0 : .22));
    try { source.stop(context.currentTime + (immediate ? 0 : .23)); } catch { /* Already stopped. */ }
  }
}

export const arenaAudio = new ArenaAudio();
