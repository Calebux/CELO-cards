// Original synthesized UI sound. No samples or third-party audio assets.
// Regenerate with: node dev/create-portrait-tap.mjs
import { mkdirSync, writeFileSync } from "node:fs";

const rate = 44100;
const duration = .09;
const samples = new Float64Array(Math.round(rate * duration));
let phase = 0;
for (let i = 0; i < samples.length; i++) {
  const t = i / rate;
  // One fixed A5 note. No pitch glide, second note or trailing chime.
  const frequency = 880;
  phase += 2 * Math.PI * frequency / rate;
  const attack = Math.min(1, t / .003);
  const tail = Math.min(1, (duration - t) / .018);
  samples[i] = attack * tail * Math.sin(phase) * Math.exp(-t / .022);
}
const peak = Math.max(...samples.map(Math.abs));
for (let i = 0; i < samples.length; i++) samples[i] *= .62 / peak;

function wav(values) {
  const buffer = Buffer.alloc(44 + values.length * 2);
  buffer.write("RIFF"); buffer.writeUInt32LE(buffer.length - 8, 4); buffer.write("WAVEfmt ", 8);
  buffer.writeUInt32LE(16, 16); buffer.writeUInt16LE(1, 20); buffer.writeUInt16LE(1, 22);
  buffer.writeUInt32LE(rate, 24); buffer.writeUInt32LE(rate * 2, 28);
  buffer.writeUInt16LE(2, 32); buffer.writeUInt16LE(16, 34);
  buffer.write("data", 36); buffer.writeUInt32LE(values.length * 2, 40);
  values.forEach((value, i) => buffer.writeInt16LE(Math.round(Math.max(-1, Math.min(1, value)) * 32767), 44 + i * 2));
  return buffer;
}
mkdirSync("public/portrait/sounds", { recursive: true });
writeFileSync("public/portrait/sounds/arcade-tap.wav", wav(samples));
// Preview the same .5 gain used in the app, with spaced and quick taps.
const preview = new Float64Array(rate * 2);
for (const start of [.1, .6, 1.15, 1.32]) {
  samples.forEach((value, i) => { preview[Math.round(start * rate) + i] += value * .5; });
}
writeFileSync("/tmp/action-order-tap-preview.wav", wav(preview));
console.log(`Created ${duration * 1000}ms arcade tap (${44 + samples.length * 2} bytes) and /tmp/action-order-tap-preview.wav`);
