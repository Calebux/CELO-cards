"use client";

import { useEffect, useRef, useState, type MouseEvent } from "react";
import { arenaAudio } from "./arenaAudio";

// Original arcade tap; share mute preferences without importing the legacy
// sound manager's landscape orientation side effect.
export function usePortraitSound() {
  const [sound, setEnabled] = useState(true);
  const [soundVolume, setSoundVolume] = useState(1);
  const volume = useRef(1);
  const enabled = useRef(true);
  const audio = useRef<HTMLAudioElement | null>(null);
  useEffect(() => {
    const read = () => {
      try {
        const prefs = JSON.parse(localStorage.getItem("ao-sound") ?? "{}");
        enabled.current = prefs.muted !== true;
        volume.current = typeof prefs.volume === "number" && Number.isFinite(prefs.volume) ? Math.max(0, Math.min(1, prefs.volume)) : 1;
        setEnabled(enabled.current);
        setSoundVolume(volume.current);
        if (!enabled.current) audio.current?.pause();
      } catch { /* Unavailable storage leaves audio usable for this session. */ }
    };
    read();
    window.addEventListener("storage", read);
    window.addEventListener("ao-sound-change", read);
    return () => {
      window.removeEventListener("storage", read);
      window.removeEventListener("ao-sound-change", read);
      audio.current?.pause();
      audio.current = null;
    };
  }, []);
  const setSound = (value: boolean) => {
    enabled.current = value;
    setEnabled(value);
    if (!value) audio.current?.pause();
    try { localStorage.setItem("ao-sound", JSON.stringify({ muted: !value, volume: volume.current })); } catch { /* Session preference still applies. */ }
    window.dispatchEvent(new CustomEvent("ao-sound-change", { detail: { muted: !value, volume: volume.current } }));
  };
  const onTap = (event: MouseEvent<HTMLElement>) => {
    if (!enabled.current || volume.current === 0 || !(event.target instanceof Element)) return;
    const control = event.target.closest<HTMLElement>('button, a[href], input[type="checkbox"], input[type="radio"], [role="button"]');
    if (!control || control.matches(':disabled, [aria-disabled="true"], [data-sound-toggle]')) return;
    arenaAudio.unlock();
    try {
      const clip = audio.current ?? (audio.current = new Audio("/portrait/sounds/arcade-tap.wav"));
      clip.volume = .5 * volume.current;
      clip.currentTime = 0;
      // Run synchronously inside the tap so mobile audio policies allow it.
      void clip.play().catch(() => {});
    } catch { /* Audio failure must never block a game action. */ }
  };
  return { sound, volume: soundVolume, setSound, onTap };
}
