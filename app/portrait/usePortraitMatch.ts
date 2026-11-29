"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { usePublicClient, useWriteContract } from "wagmi";
import { CARDS, CHARACTERS, type Card } from "../lib/gameData";
import type { RoundResult, SlotResult } from "../lib/combatEngine";
import { ARENA_ABI, ARENA_ADDRESS, matchIdToBytes32 } from "../lib/arena";
import { WAGER_AMOUNT_CELO } from "../lib/cusd";
import { bossEntryWillCharge } from "../lib/bossEntry";
import { MATCH_REGISTRY, MATCH_REGISTRY_ABI } from "../lib/matchRegistry";
import { playerFetch } from "../lib/playerFetch";
import { usePortraitAccount } from "./usePortraitAccount";
import { portraitRequest } from "./portraitApi";

export type MatchChoice = { mode: "house" | "ranked" | "private" | "join"; difficulty?: 0 | 1 | 2; room?: string; event?: boolean };
type Phase = "starting" | "lobby" | "opponent" | "loadout" | "waiting" | "combat" | "result";
export type LiveRound = RoundResult & { roundNumber: number; playerRoundsWon: number; opponentRoundsWon: number; isMatchOver: boolean; pointsEarned?: number; ultimateUsed?: boolean };
type Session = {
  version: 1; owner: string; id: string; mode: "house" | "ranked" | "private"; role: "host" | "joiner";
  fighterId: string; opponentId: string; opponentName?: string; difficulty: 0 | 1 | 2; eventIndex: number | null;
  phase: Phase; roundNumber: number; results: LiveRound[]; pending?: { cardIds: string[]; ultimate: boolean };
  selfEntered?: boolean; opponentEntered?: boolean; entryHash?: `0x${string}`; ultimateUsed: boolean; eventMessage?: string;
  registryHash?: `0x${string}`; registryConfirmed?: boolean;
};
type RoomState = { round: number; opponentCharId?: string; opponentName?: string; selfCharId?: string; selfCardIds?: string[]; slots: SlotResult[] | null; hostWins: number; opponentWins: number; selfWagered: boolean; opponentWagered: boolean; abortedBy?: string; mode: string; completed: boolean; privateRoom?: boolean };
type HouseState = { matchId: string; playerCharacterId: string; opponentCharacterId: string; difficulty: number; roundNumber: number; ultimateUsed?: boolean; completed?: boolean; lastResponse?: { data: LiveRound } };
const keyFor = (owner: string) => `ao:portrait-match:v1:${owner.toLowerCase()}`;
const chamber = (fighterId: string) => { const ids = ["kaira", "kenji", "riven", "zane", "elara"]; const index = ids.indexOf(fighterId); return [...ids.slice(index + 1), ...ids.slice(0, index + 1)]; };
const newId = () => `AO-${crypto.randomUUID().replaceAll("-", "").slice(0, 10).toUpperCase()}`;

export function usePortraitMatch() {
  const account = usePortraitAccount();
  const client = useQueryClient();
  const { writeContractAsync } = useWriteContract();
  const publicClient = usePublicClient({ chainId: 42220 });
  const [session, setSession] = useState<Session | null>(null);
  const [saved, setSaved] = useState<Session | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const current = useRef(session); current.current = session;
  const owner = useRef(account.address?.toLowerCase()); owner.current = account.address?.toLowerCase();
  const lock = useRef(false);
  const epoch = useRef(0);
  useEffect(() => {
    epoch.current++; setSession(null); setSaved(null); setError(""); setBusy(false); lock.current = false;
    try {
      const raw = account.address && localStorage.getItem(keyFor(account.address));
      const value = raw ? JSON.parse(raw) as Session : null;
      if (value?.version === 1 && value.owner === account.address?.toLowerCase() && /^[\w-]{1,160}$/.test(value.id) && CHARACTERS.some(c => c.id === value.fighterId) && Array.isArray(value.results)) setSaved(value);
    } catch { /* An unavailable cache must not stop a new game. */ }
  }, [account.address]);
  const save = useCallback((value: Session, replace = false) => {
    // Payment evidence belongs to the submitting wallet even if it changed
    // while the wallet prompt was open. Only the active account updates the UI.
    if (!replace && current.current?.owner === value.owner && current.current.id !== value.id) return;
    try {
      const existing = localStorage.getItem(keyFor(value.owner));
      if (!replace && existing && (JSON.parse(existing) as Session).id !== value.id) return;
      localStorage.setItem(keyFor(value.owner), JSON.stringify(value));
    }
    catch { if (owner.current === value.owner) setError("Browser storage is unavailable. Keep this tab open until the match ends."); }
    if (owner.current !== value.owner) return;
    setSaved(value);
    if (replace || current.current?.id === value.id) { current.current = value; setSession(value); }
  }, []);
  const perform = async (task: () => Promise<void>) => {
    if (lock.current) return;
    const generation = epoch.current; lock.current = true; setBusy(true); setError("");
    try { await task(); return generation === epoch.current; }
    catch (e) { if (generation === epoch.current) setError(e instanceof Error ? e.message : "Connection lost. Retry to recover your saved match."); return false; }
    finally { if (generation === epoch.current) { lock.current = false; setBusy(false); } }
  };
  const refreshRecord = () => {
    void client.invalidateQueries({ predicate: q => typeof q.queryKey[0] === "string" && q.queryKey[0].startsWith("portrait-") });
  };
  const accept = useCallback((value: Session, result: LiveRound) => {
    if (owner.current !== value.owner || current.current?.id !== value.id) return;
    const existing = value.results.some(r => r.roundNumber === result.roundNumber);
    save({ ...value, roundNumber: result.roundNumber, results: [...value.results.filter(r => r.roundNumber !== result.roundNumber), result],
      pending: undefined, phase: existing && value.phase === "result" ? "result" : "combat", ultimateUsed: result.ultimateUsed ?? value.ultimateUsed });
    if (result.isMatchOver) refreshRecord();
  // QueryClient is stable for this provider's lifetime.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [save]);
  const poll = useCallback(async (value: Session) => {
    const state = await portraitRequest<RoomState>(`/api/match/${value.id}?role=${value.role}&round=${value.roundNumber}`);
    if (owner.current !== value.owner || current.current?.id !== value.id) return;
    // Re-read local phase: the player can move through screens while GET is in flight.
    value = current.current;
    if (state.abortedBy) throw new Error("This match has ended because a player left. Return to Play to start another match.");
    if (state.mode !== "ranked") throw new Error("This room uses a game mode that portrait does not support.");
    const updated = { ...value, opponentId: state.opponentCharId || value.opponentId, opponentName: state.opponentName,
      selfEntered: state.selfWagered, opponentEntered: state.opponentWagered };
    if (state.slots && state.round >= value.roundNumber && !value.results.some(r => r.roundNumber === state.round)) {
      const p = state.slots.reduce((total, slot) => total + slot.playerKnock, 0);
      const o = state.slots.reduce((total, slot) => total + slot.opponentKnock, 0);
      accept(updated, { slots: state.slots, totalPlayerKnock: p, totalOpponentKnock: o, roundWinner: p > o ? "player" : o > p ? "opponent" : "draw", roundNumber: state.round,
        playerRoundsWon: state.hostWins, opponentRoundsWon: state.opponentWins, isMatchOver: state.completed || state.hostWins >= 3 || state.opponentWins >= 3 });
      return;
    }
    if (state.round > value.roundNumber && !value.results.some(r => r.roundNumber === value.roundNumber)) throw new Error("The opponent advanced the round. Return to Play and resume to sync your match.");
    if (state.selfCardIds?.length && state.round === value.roundNumber && !state.slots && value.phase !== "result") {
      save({ ...updated, phase: "waiting", pending: { cardIds: state.selfCardIds, ultimate: false } });
    } else if (value.phase === "lobby" && state.opponentCharId && state.selfWagered && state.opponentWagered) save({ ...updated, phase: "opponent" });
    else save(updated);
  }, [accept, save]);
  useEffect(() => {
    if (!session || session.owner !== owner.current || session.mode === "house" || !["lobby", "waiting", "opponent", "loadout"].includes(session.phase) || !account.serviceReady) return;
    let cancelled = false; let timer: ReturnType<typeof setTimeout>; let pingAt = 0;
    const tick = async () => {
      try {
        const value = current.current;
        if (!value || cancelled) return;
        if (value.role === "host" && value.phase === "lobby" && Date.now() - pingAt > 20_000) {
          pingAt = Date.now();
          await portraitRequest(`/api/match/${value.id}`, { action: "keepalive", role: value.role, address: value.owner }, "PATCH");
        }
        if (!cancelled) await poll(value);
        if (!cancelled) setError("");
      } catch (e) { if (!cancelled) setError(e instanceof Error ? e.message : "Reconnecting to your rival…"); }
      if (!cancelled) timer = setTimeout(tick, 2500);
    };
    timer = setTimeout(tick, 100);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [session?.id, session?.phase, session?.mode, account.serviceReady, poll]);

  const open = async (value: Session) => {
    if (!account.serviceReady || owner.current !== value.owner) throw new Error("Connect to the game service to enter a live match.");
    save(value, true);
    if (value.mode === "house") {
      const started = await portraitRequest<{ difficulty?: number }>("/api/match/vshouse/start", { matchId: value.id, playerAddress: value.owner, playerName: account.playerName, playerCharacterId: value.fighterId, opponentCharacterId: value.opponentId, difficulty: value.difficulty });
      const granted = started.difficulty;
      const difficulty = granted === 0 || granted === 1 || granted === 2 ? granted : value.difficulty;
      save({ ...value, difficulty, phase: "opponent" });
      if (difficulty !== value.difficulty) setError(`The server unlocked ${["Easy", "Moderate", "Hard"][difficulty]} for this match based on your current collection.`);
    } else {
      if (value.role === "host") await portraitRequest(`/api/match/${value.id}`, { action: "keepalive", role: "host", address: value.owner, playerName: account.playerName, mode: "ranked", privateRoom: value.mode === "private" }, "PATCH");
      else {
        const room = await portraitRequest<RoomState>(`/api/match/${value.id}?role=joiner`);
        if (room.mode !== "ranked" || room.completed || room.abortedBy) throw new Error("This room is unavailable for portrait play.");
      }
      await portraitRequest(`/api/match/${value.id}`, { role: value.role, characterId: value.fighterId, playerName: account.playerName, address: value.owner });
      save({ ...value, phase: "lobby" });
    }
    refreshRecord();
  };
  const begin = (choice: MatchChoice, fighterId: string) => perform(async () => {
    if (!owner.current || !account.connected) throw new Error("Sign in before entering a live match.");
    if (choice.mode === "join" && !/^[a-zA-Z0-9_-]{1,160}$/.test(choice.room ?? "")) throw new Error("Enter a valid room code.");
    await open({ version: 1, owner: owner.current, id: choice.mode === "join" ? choice.room! : newId(), mode: choice.mode === "join" ? "ranked" : choice.mode, role: choice.mode === "join" ? "joiner" : "host", fighterId,
      opponentId: choice.mode === "house" ? (choice.event ? chamber(fighterId)[0] : CHARACTERS[fighterId === "riven" ? 1 : 2].id) : "", difficulty: choice.difficulty ?? 1,
      eventIndex: choice.event ? 0 : null, phase: "starting", roundNumber: 1, results: [], ultimateUsed: false });
  });
  const resume = () => perform(async () => {
    const value = current.current ?? saved;
    if (!value || value.owner !== owner.current) return;
    save({ ...value }, true);
    if (value.phase === "starting") { await open(value); return; }
    if (value.mode !== "house") { await poll(value); return; }
    const { state } = await portraitRequest<{ state: HouseState | null }>(`/api/match/vshouse/start?address=${value.owner}`);
    if (!state || state.matchId !== value.id) throw new Error("This House match has expired or was replaced. Start a new match.");
    const result = state.lastResponse?.data;
    if (result && (value.pending || !value.results.some(r => r.roundNumber === result.roundNumber))) accept(value, result);
    else save(value);
  });
  const submit = (cards: Card[], ultimate: boolean) => perform(async () => {
    const value = current.current; if (!value) return;
    const pending = value.pending ?? { cardIds: cards.map(c => c.id), ultimate };
    const next = { ...value, pending, phase: "waiting" as const }; save(next);
    if (value.mode === "house") {
      const result = await portraitRequest<LiveRound>("/api/match/vshouse/resolve", { matchId: value.id, playerAddress: value.owner, playerName: account.playerName,
        playerCharacterId: value.fighterId, opponentCharacterId: value.opponentId, playerOrderCardIds: pending.cardIds, expectedRound: value.roundNumber,
        difficulty: value.eventIndex !== null && value.eventIndex >= 3 ? 3 : value.difficulty, playerUltimateActivated: pending.ultimate });
      accept(next, result);
    } else {
      await portraitRequest(`/api/match/${value.id}`, { action: "submit", role: value.role, address: value.owner, round: value.roundNumber, cardIds: pending.cardIds }, "PATCH");
      await poll(next);
    }
  });
  const enter = (pay: boolean) => perform(async () => {
    let value = current.current; if (!value || value.mode === "house") return;
    if (pay && !value.entryHash) {
      if (account.miniPay) throw new Error("Use sponsored entry in MiniPay.");
      try { localStorage.setItem(keyFor(value.owner), JSON.stringify(value)); }
      catch { throw new Error("Enable browser storage before paying so your entry receipt can be recovered."); }
      const prepared = await portraitRequest<{ ready: boolean; txHash?: `0x${string}`; contract?: string; amount?: string }>("/api/season-pass/enter", { address: value.owner, matchId: value.id, role: value.role, prepare: true });
      if (owner.current !== value.owner) return;
      if (!prepared.ready || (!prepared.txHash && (prepared.contract?.toLowerCase() !== ARENA_ADDRESS.toLowerCase() || prepared.amount !== WAGER_AMOUNT_CELO.toString()))) throw new Error("Arena entry configuration changed. Refresh before paying.");
      const hash = prepared.txHash ?? await writeContractAsync({ chainId: 42220, address: ARENA_ADDRESS, abi: ARENA_ABI, functionName: "enterMatchWithCelo", args: [matchIdToBytes32(`${value.id}:${value.role}`)], value: WAGER_AMOUNT_CELO });
      value = { ...value, entryHash: hash }; save(value);
    }
    if (owner.current !== value.owner) return;
    const response = await playerFetch("/api/season-pass/enter", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ address: value.owner, matchId: value.id, role: value.role, ...(value.entryHash ? { txHash: value.entryHash } : {}) }) });
    const result = await response.json();
    if (result.txHash) { value = { ...value, entryHash: result.txHash }; save(value); }
    if (!response.ok) throw new Error(result.error ?? "Couldn’t confirm entry. Retry confirmation.");
    await poll(value);
  });
  const nextFight = () => perform(async () => {
    const value = current.current; if (!value || value.eventIndex === null) return;
    const won = (value.results.at(-1)?.playerRoundsWon ?? 0) >= 3;
    const index = won ? value.eventIndex + 1 : value.eventIndex;
    if (index >= 5) return;
    await open({ ...value, id: newId(), eventIndex: index, opponentId: chamber(value.fighterId)[index], roundNumber: 1, results: [], pending: undefined, ultimateUsed: false, registryHash: undefined, registryConfirmed: false, phase: "starting" });
  });
  const completeEvent = () => perform(async () => {
    const value = current.current; if (!value || value.eventIndex !== 4 || (value.results.at(-1)?.playerRoundsWon ?? 0) < 3) return;
    const data = await portraitRequest<{ message?: string; pointsAwarded?: number }>("/api/house-winner", { matchId: value.id, playerAddress: value.owner, playerName: account.playerName, playerCharacterId: value.fighterId, opponentCharacterId: value.opponentId, isMiniPay: account.miniPay });
    save({ ...value, eventMessage: data.message ?? `Chamber result saved${data.pointsAwarded ? ` · ${data.pointsAwarded} points` : ""}.` }); refreshRecord();
  });
  const recordHouse = () => perform(async () => {
    let value = current.current;
    if (!value || value.mode !== "house" || !bossEntryWillCharge(account.address, account.miniPay) || !publicClient) return;
    if (!value.registryHash) {
      try { localStorage.setItem(keyFor(value.owner), JSON.stringify(value)); }
      catch { throw new Error("Enable browser storage before recording this match so its receipt can be recovered."); }
      const hash = await writeContractAsync({ chainId: 42220, address: MATCH_REGISTRY, abi: MATCH_REGISTRY_ABI, functionName: "recordMatch", args: [`vshouse:d${value.difficulty}:${value.id}`] });
      value = { ...value, registryHash: hash }; save(value);
    }
    const receipt = await publicClient.getTransactionReceipt({ hash: value.registryHash! }).catch(() => null);
    if (!receipt) throw new Error("Match record submitted. Check confirmation again shortly; no second transaction is needed.");
    if (receipt.status !== "success") { save({ ...value, registryHash: undefined }); throw new Error("The match record reverted. Your game result is still saved; you can retry the on-chain record."); }
    save({ ...value, registryConfirmed: true });
  });
  return { session: session?.owner === owner.current ? session : null, saved: saved?.owner === owner.current ? saved : null, error, busy, begin, resume, submit, enter, nextFight, completeEvent, recordHouse, canRecordHouse: bossEntryWillCharge(account.address, account.miniPay),
    changePhase: (phase: Phase) => { if (current.current) save({ ...current.current, phase }); },
    nextRound: () => { const value = current.current; if (value && !value.results.at(-1)?.isMatchOver) save({ ...value, roundNumber: value.roundNumber + 1, phase: "loadout", pending: undefined }); },
    leave: () => { setSession(null); current.current = null; setError(""); },
    abandon: () => perform(async () => {
      const value = current.current ?? saved;
      if (value && value.mode !== "house" && !value.results.at(-1)?.isMatchOver) {
        const response = await playerFetch(`/api/match/${value.id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "quit", role: value.role, address: value.owner }) });
        if (!response.ok && response.status !== 404 && response.status !== 410) {
          const data = await response.json();
          // An unsuccessful join never owned this slot; discard that draft
          // without trying to forfeit somebody else's game.
          const neverJoined = value.phase === "starting" && (response.status === 403 || data.error === "Select a character first");
          if (!neverJoined) {
            const state = response.status === 409 ? await portraitRequest<RoomState>(`/api/match/${value.id}?role=${value.role}`) : null;
            if (!state?.completed && !state?.abortedBy) throw new Error(data.error ?? "Couldn’t leave this match. Retry.");
          }
        }
      }
      if (value) localStorage.removeItem(keyFor(value.owner));
      if (value && owner.current !== value.owner) return;
      setSession(null); current.current = null; setSaved(null); setError("");
    }),
  };
}
