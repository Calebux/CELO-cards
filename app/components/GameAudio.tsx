"use client";

import { useEffect } from "react";
import { usePathname } from "next/navigation";
import { installTapSounds, setMusic, type MusicTrack } from "../lib/soundManager";

// Decides what plays where. The opening theme carries the landing page and
// menus, the battle bed runs under combat, and admin/support pages are quiet.
// The portrait app runs its own audio engine, so this stays out of its way.

function trackFor(pathname: string): MusicTrack | null | "skip" {
  if (pathname.startsWith("/portrait")) return "skip";
  if (pathname.startsWith("/ops") || pathname.startsWith("/support")) return null;
  if (pathname.startsWith("/gameplay")) return "battle";
  return "theme";
}

export function GameAudio() {
  const pathname = usePathname() ?? "/";
  const track = trackFor(pathname);

  useEffect(() => {
    if (track !== "skip" && track !== null) return installTapSounds();
  }, [track]);

  useEffect(() => {
    if (track === "skip") { setMusic(null); return; }
    setMusic(track);
    return () => setMusic(null);
  }, [track]);

  return null;
}
