"use client";

import { useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { Card } from "../lib/gameData";
import type { CardProgressPayload } from "../lib/cardProgress";
import type { MintRecord } from "../lib/nft";
import { getCardMasterySnapshot, getCardForgeProgress, getCardMasteryPerkCopy } from "../lib/cardMastery";
import { useAttunementSync } from "../lib/useSignatureCardSync";
import { usePortraitAccount } from "./usePortraitAccount";
import { portraitRequest, usePortraitResource } from "./portraitApi";
import s from "./hub.module.css";

export function PortraitProgression({ card }: { card: Card }) {
  const account = usePortraitAccount();
  const progress = usePortraitResource<CardProgressPayload>("/api/card-progress");
  const forged = usePortraitResource<{ minted: MintRecord[] }>("/api/nft/mint");
  const { toggleAttunedCard } = useAttunementSync();
  const client = useQueryClient();
  const locked = useRef(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  if (!account.connected || !account.serviceReady || card.isWild || (card.isPremium && !account.owned.includes(card.id))) return null;
  const stats = progress.data?.cardPerformance[card.id];
  const mastery = getCardMasterySnapshot(stats);
  const forge = getCardForgeProgress(stats);
  const attuned = progress.data?.attunedCardIds.includes(card.id) ?? false;
  const record = forged.data?.minted.find(item => item.cardId === card.id);
  const act = async (kind: "attune" | "forge") => {
    if (locked.current || !progress.data) return;
    locked.current = true; setBusy(true); setMessage("");
    try {
      if (kind === "attune") await toggleAttunedCard(progress.data.attunedCardIds, card.id);
      else await portraitRequest("/api/nft/mint", { address: account.address, cardId: card.id });
      await client.invalidateQueries({ queryKey: ["portrait-resource", account.address?.toLowerCase()] });
      setMessage(kind === "forge" ? "Collectible forged and saved to your profile." : "Attunement saved.");
    } catch (e) { setMessage(e instanceof Error ? e.message : "Couldn’t save. Please retry."); }
    finally { locked.current = false; setBusy(false); }
  };
  return <section className={s.panel} aria-label="Card mastery">
    <h3>MASTERY · TIER {mastery.tier}</h3>
    {progress.isPending ? <p>Loading card progress…</p> : progress.isError ? <p role="alert">Couldn’t load mastery. <button onClick={() => void progress.refetch()}>Retry</button></p> : <>
      <p>{mastery.xp} XP {mastery.nextTierXp !== null && ` / ${mastery.nextTierXp} XP to tier ${mastery.nextTier}`}</p>
      <progress aria-label="Mastery progress" max={1} value={mastery.progressToNext} style={{ width: "100%", accentColor: card.color }} />
      <p className={s.notice}>{getCardMasteryPerkCopy()} Attune up to two cards.</p>
      <button className={s.action} disabled={busy || (!attuned && progress.data!.attunedCardIds.length >= 2)} onClick={() => void act("attune")}>{busy ? "SAVING…" : attuned ? "REMOVE ATTUNEMENT" : "ATTUNE CARD"}</button>
      <h3>FORGE COLLECTIBLE</h3>
      <p className={s.notice}>Earn this card’s prestige badge through live matches. Forging saves a game collectible; it does not mint an on-chain NFT.</p>
      <div className={`${s.stats} ${s.forgeRequirements}`}>{forge.requirements.map(item => <div key={item.label}><strong>{Math.min(item.current, item.target)}/{item.target}</strong><span>{item.label}</span></div>)}</div>
      {forged.isError ? <p role="alert">Couldn’t load forged cards. <button onClick={() => void forged.refetch()}>Retry</button></p> : <button className={s.action} disabled={busy || !forge.ready || !!record || forged.isPending} onClick={() => void act("forge")}>{record ? `FORGED · #${record.tokenId}` : "FORGE CARD"}</button>}
    </>}
    {message && <p role="status" className={s.notice}>{message}</p>}
  </section>;
}
