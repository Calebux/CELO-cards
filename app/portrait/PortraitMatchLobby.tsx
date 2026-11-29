"use client";

import { formatEther } from "viem";
import { WAGER_AMOUNT_CELO } from "../lib/cusd";
import { usePortraitAccount } from "./usePortraitAccount";
import { usePortraitResource } from "./portraitApi";
import { ResourceError, ServiceGate } from "./PortraitRewards";
import type { MatchChoice, usePortraitMatch } from "./usePortraitMatch";
import s from "./hub.module.css";

export function PortraitOpenRooms({ join }: { join: (choice: MatchChoice) => void }) {
  const account = usePortraitAccount();
  const rooms = usePortraitResource<{ matches: { id: string; hostName: string | null; hostAddress: string | null; mode: string }[] }>("/api/matches/live");
  return <ServiceGate><section className={s.panel}><h2>OPEN ARENAS</h2><ResourceError error={rooms.error} retry={rooms.refetch} />{rooms.isPending && <p>Finding rivals…</p>}{rooms.data && !rooms.data.matches.length && <p className={s.notice}>No open rooms. Create a match and invite a rival.</p>}<div className={s.stack}>{rooms.data?.matches.filter(room => room.mode === "ranked" && room.hostAddress?.toLowerCase() !== account.address?.toLowerCase()).map(room => <button key={room.id} className={s.menuTile} onClick={() => join({ mode: "join", room: room.id })}><span><strong>{room.hostName || "Player"}</strong><small>{room.id}</small></span><span>JOIN →</span></button>)}</div><button className={s.action} onClick={() => void rooms.refetch()}>REFRESH ROOMS</button></section></ServiceGate>;
}

export function PortraitMatchLobby({ live, openPass }: { live: ReturnType<typeof usePortraitMatch>; openPass: () => void }) {
  const account = usePortraitAccount();
  const session = live.session;
  if (!session) return null;
  return <div className={s.page}><header className={s.pageHeading}><p>ACTION ORDER / LIVE ARENA</p><h1>{session.phase === "starting" ? "OPENING ARENA" : session.phase === "waiting" ? "ORDER LOCKED" : "MATCH LOBBY"}</h1><span>{session.phase === "waiting" ? "Your sequence is saved. Waiting for the round result." : "Both fighters must complete entry before choosing cards."}</span></header>
    <section className={s.panel}><p className={s.roomCode}>{session.id}</p>{session.mode !== "house" && <><button className={s.action} onClick={() => void navigator.clipboard.writeText(session.id).catch(() => {})}>COPY ROOM CODE</button><div className={s.stats}><div><strong>YOU</strong><span>{session.selfEntered ? "ENTRY CONFIRMED" : "ENTRY REQUIRED"}</span></div><div><strong>{session.opponentName || "RIVAL"}</strong><span>{!session.opponentId ? "WAITING FOR PLAYER" : session.opponentEntered ? "ENTRY CONFIRMED" : "ENTRY REQUIRED"}</span></div></div>
      {!session.selfEntered && session.phase === "lobby" && <><p className={s.notice}>Your free game or season pass covers access. Confirm the sponsored arena entry to continue.</p><button className={`${s.action} ${s.primary}`} disabled={live.busy} onClick={() => void live.enter(false)}>{live.busy ? "CONFIRMING…" : session.entryHash ? "RETRY ENTRY CONFIRMATION" : "CONFIRM SPONSORED ENTRY"}</button>{!account.miniPay && !session.entryHash && <><p className={s.notice}>If sponsorship is unavailable, you can choose to pay the arena entry fee yourself. Your wallet will show the fee and network cost before approval.</p><button className={s.action} disabled={live.busy} onClick={() => void live.enter(true)}>PAY {formatEther(WAGER_AMOUNT_CELO)} CELO ENTRY</button></>}</>}
    </>}{session.mode === "house" && session.eventIndex !== null && <p>UPPER CHAMBER · FIGHT {session.eventIndex + 1} OF 5</p>}</section>
    {live.error && <p role="alert" className={s.error}>{live.error}</p>}
    {live.error && /pass|free.+(used|exhausted)/i.test(live.error) && <button className={`${s.action} ${s.primary}`} onClick={openPass}>VIEW SEASON PASS</button>}
    <button className={s.action} disabled={live.busy} onClick={() => session.phase === "waiting" && session.pending ? void live.submit([], false) : void live.resume()}>{live.busy ? "CONNECTING…" : session.phase === "waiting" ? "CHECK / RETRY LOCKED ORDER" : "RECONNECT"}</button>
    <p className={s.notice}>A retry uses the same match and locked order. Refreshing this browser preserves your match.</p>
  </div>;
}
