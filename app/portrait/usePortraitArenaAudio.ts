"use client";

import { useEffect, useRef } from "react";
import { arenaAudio } from "./arenaAudio";

export function usePortraitArenaAudio(stage: string, fighter: string, opponent: string, sound: boolean, volume: number) {
  const previous = useRef({ stage: "", fighter: "", opponent: "" });
  useEffect(() => {
    const last = previous.current;
    previous.current = { stage, fighter, opponent };
    arenaAudio.setVolume(sound ? volume : 0);
    const selection = ["fighter", "opponent"].includes(stage);
    const quiet = ["loadout", "combat", "starting", "waiting", "result"].includes(stage);
    arenaAudio.setMusic(!sound || volume === 0 || quiet ? null : selection ? "arena" : "welcome", !sound || volume === 0);
    if (!sound || volume === 0 || !selection || document.hidden) return;
    // Debounce roster browsing; only the final choice speaks. All scheduled
    // names are cancelled when the player advances, goes back or mutes.
    const timer = window.setTimeout(() => {
      if (stage === "opponent") void arenaAudio.announce([fighter, "versus", opponent], .2);
      else if (last.stage !== "fighter") void arenaAudio.announce(["choose"]);
      else if (last.fighter !== fighter) void arenaAudio.announce([fighter]);
    }, stage === "fighter" ? 140 : 0);
    return () => { window.clearTimeout(timer); arenaAudio.stopVoice(); };
  }, [stage, fighter, opponent, sound, volume]);

  useEffect(() => {
    const hide = () => arenaAudio.setHidden(document.hidden);
    document.addEventListener("visibilitychange", hide);
    return () => { document.removeEventListener("visibilitychange", hide); arenaAudio.stop(true); };
  }, []);
}
