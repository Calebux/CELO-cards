"use client";

import { useLayoutEffect, useRef, useState } from "react";
import { usePortraitAccount } from "./usePortraitAccount";
import { SeasonPassCallout } from "./PortraitSeasonPass";
import type { MatchChoice } from "./usePortraitMatch";
import h from "./hub.module.css";
import s from "./match-setup.module.css";

export type SetupMode = "house" | "ranked" | "private";
const modes = {
  house: { title: "VS HOUSE", icon: "smart_toy", description: "Take on the House AI. First to three rounds." },
  ranked: { title: "RANKED", icon: "military_tech", description: "Face another player and fight for your place on the leaderboard." },
  private: { title: "PRIVATE MATCH", icon: "group", description: "Choose your fighter, then share your room code with a friend." },
};

export default function PortraitMatchSetup({ mode, close, play, playLive, openPass, reduced }: {
  mode: SetupMode; close: () => void; play: () => void; playLive: (choice: MatchChoice) => void; openPass: () => void; reduced: boolean;
}) {
  const account = usePortraitAccount();
  const dialog = useRef<HTMLDialogElement>(null);
  const [difficulty, setDifficulty] = useState<0 | 1 | 2>(1);
  const details = modes[mode];
  const canPlayLive = account.connected && account.serviceReady;
  useLayoutEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const element = dialog.current;
    element?.showModal();
    return () => { element?.close(); if (previous?.isConnected) previous.focus({ preventScroll: true }); };
  }, []);
  return <dialog ref={dialog} className={s.dialog} data-reduced-motion={reduced || undefined} aria-labelledby="portrait-match-setup-title"
    onCancel={event => { event.preventDefault(); close(); }} onClick={event => { if (event.target === event.currentTarget) close(); }}>
    <div className={s.frame}>
      <header className={s.header}><div><p>ENTER THE ARENA</p><h2 id="portrait-match-setup-title"><span className="material-icons" aria-hidden="true">{details.icon}</span>{details.title}</h2></div><button onClick={close} aria-label="Close match setup" autoFocus><span className="material-icons" aria-hidden="true">close</span></button></header>
      <div className={s.body}>
        <div className={s.art}><img src="/new-assets/gameplay-landing-lite.webp" alt="" /><span>{mode === "house" ? "YOU VS THE HOUSE" : mode === "ranked" ? "FIGHT FOR YOUR RANK" : "YOUR ROOM. YOUR RIVAL."}</span></div>
        <p className={s.description}>{details.description}</p>
        {mode === "house" && <>
          <p className={s.label}>CHOOSE DIFFICULTY</p>
          <div className={h.filterBar} role="group" aria-label="House difficulty">{([0, 1, 2] as const).map(value => <button key={value} aria-pressed={difficulty === value} disabled={value === 2 && !account.owned.length} onClick={() => setDifficulty(value)}>{["EASY", "MODERATE", "HARD"][value]}</button>)}</div>
          <p className={s.hint}>Hard unlocks with an owned premium card.</p>
        </>}
        <SeasonPassCallout open={openPass} />
        {!account.connected && <p className={s.hint}>{account.miniPay ? "Connecting your MiniPay wallet…" : "Sign in to play live and save your progress."}</p>}
        {account.connected && !account.serviceReady && <p role="status" className={s.hint}>Live entry is temporarily unavailable. Please try again.</p>}
        {account.error && <p role="alert" className={h.error}>{account.error}</p>}
      </div>
      <footer className={s.footer}>
        {canPlayLive ? <button className={`${h.action} ${h.primary}`} onClick={() => { close(); playLive({ mode, difficulty }); }}>SELECT FIGHTER<span className="material-icons" aria-hidden="true">arrow_forward</span></button> : <button className={`${h.action} ${h.primary}`} disabled={account.connected || account.miniPay || account.busy} onClick={() => { close(); void account.signIn(); }}>{account.connected ? "LIVE ENTRY UNAVAILABLE" : account.miniPay ? "CONNECTING WALLET…" : "SIGN IN TO PLAY"}<span className="material-icons" aria-hidden="true">login</span></button>}
        {mode === "house" && <button className={s.practice} onClick={() => { close(); play(); }}>FREE PRACTICE<span>First to two · No entry or rewards</span></button>}
      </footer>
    </div>
  </dialog>;
}
