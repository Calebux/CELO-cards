// Original 96 BPM electronic selection loop. No third-party samples.
import { mkdirSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
const rate = 44100, beat = 60 / 96, duration = beat * 16;
const data = new Float64Array(Math.round(rate * duration));
const hz = midi => 440 * 2 ** ((midi - 69) / 12);
let seed = 19, lastNoise = 0;
for (let i = 0; i < data.length; i++) {
  const t = i / rate, step = Math.floor(t / (beat / 2));
  const chord = t < duration / 2 ? [62,65,69,72] : [58,62,65,69];
  const root = t < duration / 2 ? 38 : 34;
  const u = t % beat, eighth = t % (beat / 2);
  const soft = (f, at) => Math.sin(2 * Math.PI * f * at) + .1 * Math.sin(2 * Math.PI * f * 2 * at);
  const arp = soft(hz(chord[[0,2,1,3,2,1,3,2][step % 8]] + 12), eighth) * Math.min(1,eighth/.008) * Math.exp(-eighth/.1) * .12;
  const bass = soft(hz(root), u) * Math.min(1,u/.015) * Math.exp(-u/.22) * .15;
  const kick = Math.sin(2*Math.PI*(48*u + 3*(1-Math.exp(-u/.025)))) * Math.min(1,u/.003) * Math.exp(-u/.06) * .12;
  seed = (Math.imul(seed,1664525) + 1013904223) >>> 0;
  const noise = seed / 2147483648 - 1, high = noise - lastNoise; lastNoise = noise;
  const hat = high * Math.min(1,eighth/.002) * Math.exp(-eighth/.012) * .012;
  const bar = t % (beat*8), swell = Math.min(1,bar/.4,(beat*8-bar)/.4);
  const pad = chord.reduce((sum,n) => sum + Math.sin(2*Math.PI*hz(n)*t),0) * .022 * swell;
  const edge = Math.min(1,t/.04,(duration-t)/.04);
  data[i] = edge * (arp + bass + kick + hat + pad);
}
const buffer = Buffer.alloc(44 + data.length * 2);
buffer.write("RIFF"); buffer.writeUInt32LE(buffer.length-8,4); buffer.write("WAVEfmt ",8);
buffer.writeUInt32LE(16,16); buffer.writeUInt16LE(1,20); buffer.writeUInt16LE(1,22);
buffer.writeUInt32LE(rate,24); buffer.writeUInt32LE(rate*2,28); buffer.writeUInt16LE(2,32); buffer.writeUInt16LE(16,34);
buffer.write("data",36); buffer.writeUInt32LE(data.length*2,40);
data.forEach((v,i)=>buffer.writeInt16LE(Math.round(Math.max(-1,Math.min(1,v))*32767),44+i*2));
writeFileSync("/tmp/action-order-arena-bed.wav",buffer);
mkdirSync("public/portrait/sounds",{recursive:true});
execFileSync("ffmpeg",["-y","-v","error","-i","/tmp/action-order-arena-bed.wav","-codec:a","libmp3lame","-b:a","96k","public/portrait/sounds/arena-pulse.mp3"]);
console.log(`Created ${duration}s original arena pulse.`);
