"use client";

import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import type { ServerMatchRecord, PlayerEntry } from "../lib/leaderboard";
import { CHARACTERS } from "../lib/gameData";
import { usePortraitAccount } from "./usePortraitAccount";
import s from "./hub.module.css";

async function read<T>(url: string): Promise<T> {
  const result = await fetch(url, { cache: "no-store" });
  if (!result.ok) throw new Error("Couldn't load your record. Please retry.");
  return result.json();
}

export function PortraitMatchRecord({ summary = false }: { summary?: boolean }) {
  const account = usePortraitAccount();
  const { data, isPending, isError, refetch } = useQuery({ queryKey: ["portrait-history", account.address],
    enabled: account.connected && account.serviceReady,
    queryFn: () => read<ServerMatchRecord[]>(`/api/history?address=${account.address}`),
  });
  if (!account.connected) return <p className={s.notice}>Sign in to see your saved match history.</p>;
  if (!account.serviceReady) return <p className={s.notice}>Online match history is unavailable in this local environment.</p>;
  if (isPending) return <p role="status" className={s.notice}>Loading your match history…</p>;
  if (isError) return <p role="alert" className={s.error}>Couldn't load your record. <button onClick={() => void refetch()}>Retry</button></p>;
  const records = data ?? [];
  if (summary) {
    const wins = records.filter(item => item.outcome === "win").length;
    return <><div className={s.stats}><div><strong>{records.length}</strong><span>RECENT MATCHES</span></div><div><strong>{wins}</strong><span>WINS</span></div><div><strong>{records.length ? `${Math.round(wins / records.length * 100)}%` : "—"}</strong><span>WIN RATE</span></div></div><p className={s.notice}>Your most recent {records.length} online matches, up to 50. Practice matches below are separate.</p></>;
  }
  return <><div className={s.sectionTitle}><h2>ONLINE MATCHES</h2></div>{records.length ? records.map(record => <article className={s.panel} key={record.id}>
    <h2 style={{ color: record.outcome === "win" ? "#8ce3b5" : "#fca5a5" }}>{record.outcome === "win" ? "VICTORY" : "DEFEAT"} · {record.playerRoundsWon} – {record.opponentRoundsWon}</h2>
    <p>{CHARACTERS.find(c => c.id === record.playerCharId)?.name ?? record.playerCharId} vs {CHARACTERS.find(c => c.id === record.opponentCharId)?.name ?? record.opponentCharId}</p><p className={s.notice}>{new Date(record.date).toLocaleDateString()} · {record.pointsEarned} points</p>
  </article>) : <p className={s.notice}>No saved online matches yet.</p>}</>;
}

export function PortraitLeaderboard() {
  const account = usePortraitAccount();
  const [tab, setTab] = useState<"weekly" | "ranked" | "casual">("weekly");
  const { data, isPending, isError, refetch } = useQuery({ queryKey: ["portrait-leaderboard", tab], enabled: account.serviceReady,
    queryFn: () => read<{ players: (PlayerEntry & { rank: number })[]; resetsAt?: number }>(`/api/leaderboard?tab=${tab}&limit=50`),
  });
  return <>
    <div className={s.filterBar} role="group" aria-label="Leaderboard mode">{(["weekly", "ranked", "casual"] as const).map(value => <button aria-pressed={tab === value} key={value} onClick={() => setTab(value)}>{value}</button>)}</div>
    {!account.serviceReady ? <p className={s.notice}>The online leaderboard is unavailable in this local environment.</p> : isPending ? <p role="status" className={s.notice}>Loading standings…</p> : isError ? <p role="alert" className={s.error}>Couldn't load standings. <button onClick={() => void refetch()}>Retry</button></p> : <>
      {tab === "weekly" && data?.resetsAt && <p className={s.notice}>House and Ranked matches this week. Resets {new Date(data.resetsAt).toLocaleString(undefined, { weekday: "short", hour: "2-digit", minute: "2-digit" })}.</p>}
      <div className={s.tableHead}><span>PLAYER</span><span>POINTS</span><span>WINS</span></div>
      {data?.players.map(player => <div className={s.rankRow} key={player.address}><span><b>{player.rank}</b>{player.name || (account.miniPay ? "Player" : `${player.address.slice(0, 6)}…${player.address.slice(-4)}`)}</span><strong>{player.points}</strong><span>{player.wins}</span></div>)}
      {!data?.players.length && <p className={s.notice}>No standings yet.</p>}
    </>}
  </>;
}
