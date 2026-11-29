// A short, original crystal/pluck cue. Synthesized locally so even the first
// touch has feedback before any audio file has downloaded.
export function playTouchTone(context: AudioContext, destination: AudioNode) {
  const now = context.currentTime;
  for (const [frequency, delay, level] of [[880, 0, .14], [1320, .018, .07]]) {
    const tone = context.createOscillator();
    const envelope = context.createGain();
    tone.type = "sine";
    tone.frequency.setValueAtTime(frequency * 1.12, now + delay);
    tone.frequency.exponentialRampToValueAtTime(frequency, now + delay + .035);
    envelope.gain.setValueAtTime(0, now);
    envelope.gain.setValueAtTime(0, now + delay);
    envelope.gain.linearRampToValueAtTime(level, now + delay + .004);
    envelope.gain.exponentialRampToValueAtTime(.0001, now + delay + .085);
    tone.connect(envelope);
    envelope.connect(destination);
    tone.onended = () => { tone.disconnect(); envelope.disconnect(); };
    tone.start(now + delay);
    tone.stop(now + delay + .09);
  }
}

const CONTROLS = 'button, a[href], [role="button"], [role="tab"], [role="switch"], label, input[type="checkbox"], input[type="radio"], select, summary';

export function isAudibleControl(target: EventTarget | null) {
  if (!(target instanceof Element)) return false;
  if (target.closest('[data-silent], [data-sound-toggle], :disabled, [aria-disabled="true"], [inert]')) return false;
  const control = target.closest(CONTROLS);
  if (control) {
    if (control instanceof HTMLLabelElement && control.control?.matches(':disabled, [data-sound-toggle]')) return false;
    return true;
  }
  // Existing landscape cards use divs with click handlers.
  let node: Element | null = target;
  for (let depth = 0; node && depth < 4; depth++, node = node.parentElement) {
    if (getComputedStyle(node).cursor === "pointer") return true;
  }
  return false;
}
