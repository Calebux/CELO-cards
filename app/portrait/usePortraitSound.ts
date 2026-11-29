"use client";

import { useEffect, useRef, useState } from "react";
import { arenaAudio } from "./arenaAudio";
import { isAudibleControl } from "../lib/touchAudio";

// Original arcade tap; share mute preferences without importing the legacy
// sound manager's landscape orientation side effect.
export function usePortraitSound() {
  const [sound, setEnabled] = useState(true);
  const [soundVolume, setSoundVolume] = useState(1);
  const volume = useRef(1);
  const enabled = useRef(true);
  useEffect(() => {
    const read = () => {
      try {
        const prefs = JSON.parse(localStorage.getItem("ao-sound") ?? "{}");
        enabled.current = prefs.muted !== true;
        volume.current = typeof prefs.volume === "number" && Number.isFinite(prefs.volume) ? Math.max(0, Math.min(1, prefs.volume)) : 1;
        setEnabled(enabled.current);
        setSoundVolume(volume.current);
        arenaAudio.setVolume(enabled.current ? volume.current : 0);
      } catch { /* Unavailable storage leaves audio usable for this session. */ }
    };
    read();
    window.addEventListener("storage", read);
    window.addEventListener("ao-sound-change", read);
    let lastPointerAt = -Infinity;
    let labelControl: HTMLElement | null = null;
    const pointer = (event: PointerEvent) => {
      if (event.button !== 0 || !event.isPrimary) return;
      lastPointerAt = performance.now();
      labelControl = event.target instanceof Element ? event.target.closest("label")?.control ?? null : null;
      arenaAudio.unlock();
      if (enabled.current && isAudibleControl(event.target)) arenaAudio.tap();
    };
    const click = (event: MouseEvent) => {
      arenaAudio.unlock();
      if (event.detail !== 0 || (event.target === labelControl && performance.now() - lastPointerAt < 700)) return;
      if (enabled.current && isAudibleControl(event.target)) arenaAudio.tap();
    };
    const key = () => arenaAudio.unlock();
    window.addEventListener("pointerdown", pointer, { capture: true, passive: true });
    window.addEventListener("click", click, true);
    window.addEventListener("keydown", key, true);
    return () => {
      window.removeEventListener("storage", read);
      window.removeEventListener("ao-sound-change", read);
      window.removeEventListener("pointerdown", pointer, true);
      window.removeEventListener("click", click, true);
      window.removeEventListener("keydown", key, true);
    };
  }, []);
  const setSound = (value: boolean) => {
    enabled.current = value;
    setEnabled(value);
    arenaAudio.unlock();
    arenaAudio.setVolume(value ? volume.current : 0);
    try { localStorage.setItem("ao-sound", JSON.stringify({ muted: !value, volume: volume.current })); } catch { /* Session preference still applies. */ }
    window.dispatchEvent(new CustomEvent("ao-sound-change", { detail: { muted: !value, volume: volume.current } }));
  };
  return { sound, volume: soundVolume, setSound };
}
