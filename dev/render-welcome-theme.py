"""Render Action Order's original anime-inspired menu instrumental.

Python standard library + ffmpeg; no samples, external music or runtime API.
16 bars at 132 BPM, D minor / Bb / F / C, with bells, strings, bass and drums.
The delay tails wrap around the loop to avoid a silent seam.
"""
from array import array
from math import sin, exp, pi, sqrt, tanh
from pathlib import Path
import random
import subprocess
import tempfile
import wave

RATE = 44100
BEAT = 60 / 132
LENGTH = round(64 * BEAT * RATE)
left, right = array('f', [0]) * LENGTH, array('f', [0]) * LENGTH
rng = random.Random(2026)


def add(start, samples, level=1, pan=0, echo=False):
    offset = round(start * RATE)
    gl, gr = sqrt((1 - pan) / 2) * level, sqrt((1 + pan) / 2) * level
    for i, value in enumerate(samples):
        at = (offset + i) % LENGTH
        left[at] += value * gl
        right[at] += value * gr
        if echo:
            for delay, decay in [(BEAT * .75, .23), (BEAT * 1.5, .10)]:
                tail = (at + round(delay * RATE)) % LENGTH
                left[tail] += value * gr * decay
                right[tail] += value * gl * decay


def note(midi, duration, voice):
    frequency = 440 * 2 ** ((midi - 69) / 12)
    count = round(duration * RATE)
    for i in range(count):
        t = i / RATE
        phase = 2 * pi * frequency * t
        release = min(1, (duration - t) / .065)
        if voice == 'bell':
            envelope = min(1, t / .004) * exp(-4.8 * t) * release
            value = sin(phase) + .28 * sin(phase * 2) * exp(-5 * t) + .12 * sin(phase * 3)
        elif voice == 'string':
            envelope = min(1, t / .16) * min(1, (duration - t) / .22)
            value = (sin(phase) + .45 * sin(phase * 1.003) + .23 * sin(2 * phase) + .10 * sin(3 * phase)) / 1.78
        else:
            envelope = min(1, t / .008) * exp(-2.5 * t) * release
            value = sin(phase) + .22 * sin(phase * 2)
        yield value * envelope


def drum(kind):
    duration = {'kick': .25, 'snare': .15, 'hat': .055}[kind]
    phase = 0
    for i in range(round(duration * RATE)):
        t = i / RATE
        noise = rng.uniform(-1, 1)
        if kind == 'kick':
            phase += 2 * pi * (48 + 105 * exp(-40 * t)) / RATE
            value = sin(phase) * exp(-17 * t)
        elif kind == 'snare':
            value = (.7 * noise + .3 * sin(2 * pi * 185 * t)) * exp(-32 * t)
        else:
            value = noise * exp(-85 * t)
        yield value * min(1, t / .001) * min(1, (duration - t) / .008)


chords = [(50, 57, 62, 65, 69), (46, 53, 58, 62, 65), (41, 53, 57, 60, 65), (48, 55, 60, 64, 67)]
melodies = [
    [(0, 74, .75), (1, 77, .5), (1.5, 76, .5), (2, 74, 1), (3, 69, .75)],
    [(0, 70, .75), (1, 74, .5), (1.5, 77, .5), (2, 81, 1.5)],
    [(0, 79, .75), (1, 77, .5), (1.5, 76, .5), (2, 72, .75), (3, 69, .75)],
    [(0, 72, .5), (.5, 76, .5), (1, 79, 1), (2.5, 76, .5), (3, 72, .75)],
    [(0, 81, 1), (1.5, 77, .5), (2, 74, .75), (3, 76, .75)],
    [(0, 77, 1.5), (2, 74, .5), (2.5, 70, .5), (3, 74, .75)],
    [(0, 72, .75), (1, 77, .5), (1.5, 79, .5), (2, 81, 1), (3, 79, .75)],
    [(0, 76, 1), (1.5, 72, .5), (2, 67, .75), (3, 69, .5), (3.5, 72, .5)],
]
for bar in range(16):
    start = bar * 4 * BEAT
    chord = chords[bar % 4]
    for index, pitch in enumerate(chord[1:]):
        add(start, note(pitch, 4 * BEAT, 'string'), .065, (index - 1.5) / 2)
    for beat in range(4):
        add(start + beat * BEAT, note(chord[0], BEAT * .8, 'bass'), .21)
        add(start + beat * BEAT, drum('kick' if beat % 2 == 0 else 'snare'), .25 if beat % 2 == 0 else .13)
    for step in range(8):
        add(start + step * BEAT / 2, drum('hat'), .045, .25 if step % 2 else -.25)
        pitch = chord[1 + [0, 2, 1, 3, 2, 1, 3, 2][step]] + 12
        add(start + step * BEAT / 2, note(pitch, BEAT * .7, 'bell'), .034, -.55 if step % 2 else .55, True)
    for offset, pitch, beats in melodies[bar % 8]:
        add(start + offset * BEAT, note(pitch, beats * BEAT + .15, 'bell'), .20, .08, True)

# Gentle saturation and shared normalization preserve the stereo image.
peak = max(max(abs(x) for x in left), max(abs(x) for x in right))
pcm = array('h')
for l, r in zip(left, right):
    pcm.extend((round(tanh(l / peak * 1.15) * 27000), round(tanh(r / peak * 1.15) * 27000)))
destination = Path(__file__).resolve().parents[1] / 'public/Sounds/sfx/welcome-anime-v1.mp3'
with tempfile.TemporaryDirectory() as temp:
    wav = Path(temp) / 'theme.wav'
    with wave.open(str(wav), 'wb') as out:
        out.setnchannels(2)
        out.setsampwidth(2)
        out.setframerate(RATE)
        out.writeframes(pcm.tobytes())
    subprocess.run(['ffmpeg', '-v', 'error', '-y', '-i', str(wav), '-codec:a', 'libmp3lame', '-b:a', '128k',
                    '-metadata', 'title=First Light - Action Order', '-metadata', 'comment=Original procedural composition', str(destination)], check=True)
print(f'Rendered {destination.name}: {LENGTH / RATE:.2f}s, {destination.stat().st_size // 1024} KiB')
