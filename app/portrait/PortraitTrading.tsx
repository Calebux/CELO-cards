"use client";

import { useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { CARDS } from "../lib/gameData";
import type { TradeOffer } from "../lib/cardTrade";
import { usePortraitAccount } from "./usePortraitAccount";
import { portraitRequest, usePortraitResource } from "./portraitApi";
import { ResourceError, ServiceGate } from "./PortraitRewards";
import s from "./hub.module.css";

export default function PortraitTrading() {
  const account = usePortraitAccount();
  const client = useQueryClient();
  const [view, setView] = useState<"inbox" | "outbox">("inbox");
  const offers = usePortraitResource<{ offers: TradeOffer[]; names: Record<string, string> }>(`/api/trade?view=${view}`, true, 5000);
  const cards = CARDS.filter(card => card.isPremium && account.owned.includes(card.id));
  const [offer, setOffer] = useState("");
  const [request, setRequest] = useState("");
  const [recipient, setRecipient] = useState("");
  const [review, setReview] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const lock = useRef(false);
  const cardName = (id: string | null) => CARDS.find(card => card.id === id)?.name ?? "Gift · nothing requested";
  const mutate = async (body: unknown, method: string) => {
    if (lock.current) return; lock.current = true; setBusy(true); setMessage("");
    try {
      await portraitRequest("/api/trade", body, method);
      setReview(false); setMessage(method === "POST" ? "Offer sent. Your rival can review it in their inbox." : "Trade updated.");
      await Promise.all([account.refresh(), client.invalidateQueries({ queryKey: ["portrait-resource", account.address?.toLowerCase()] })]);
    } catch (e) { setMessage(e instanceof Error ? e.message : "Couldn’t update this trade. Refresh before retrying."); }
    finally { lock.current = false; setBusy(false); }
  };
  return <ServiceGate><section className={s.panel}><h2>MAKE AN OFFER</h2><p className={s.notice}>Exchange premium cards with another player. Ownership changes only when they accept. Offers expire after seven days.</p>
    {account.ownershipError ? <ResourceError error={new Error("Couldn’t load owned cards.")} retry={account.refresh} /> : !cards.length ? <p className={s.notice}>You need a premium card in your collection to send an offer.</p> : <form onSubmit={e => { e.preventDefault(); setReview(true); }}>
      <label className={s.field}>RIVAL’S PLAYER NAME<input value={recipient} onChange={e => { setRecipient(e.target.value); setReview(false); }} required maxLength={32} autoComplete="off" /></label>
      <label className={s.field}>YOU GIVE<select aria-label="YOU GIVE" required value={offer} onChange={e => { setOffer(e.target.value); setReview(false); }}><option value="">Choose an owned card</option>{cards.map(card => <option key={card.id} value={card.id}>{card.name}</option>)}</select></label>
      <label className={s.field}>YOU RECEIVE<select aria-label="YOU RECEIVE" value={request} onChange={e => { setRequest(e.target.value); setReview(false); }}><option value="">Nothing · send as a gift</option>{CARDS.filter(card => card.isPremium && card.id !== offer).map(card => <option key={card.id} value={card.id}>{card.name}</option>)}</select></label>
      <button className={s.action} disabled={busy || !cards.some(card => card.id === offer) || offer === request}>REVIEW OFFER</button>
    </form>}
    {review && <div className={s.panel}><h3>{request ? "CONFIRM EXCHANGE" : "CONFIRM GIFT"}</h3><p>To {recipient}: {cardName(offer)} → {cardName(request || null)}</p><p className={s.notice}>{request ? "The other player must own the requested card when accepting." : "You will receive no card in return."}</p><button className={`${s.action} ${s.primary}`} disabled={busy || !cards.some(card => card.id === offer)} onClick={() => void mutate({ fromAddress: account.address, toUsername: recipient.trim(), offeredCardId: offer, requestedCardId: request || null }, "POST")}>{busy ? "SENDING…" : "SEND OFFER"}</button></div>}
  </section>
    <div className={s.filterBar} role="group" aria-label="Trade mailbox">{(["inbox", "outbox"] as const).map(item => <button key={item} aria-pressed={view === item} onClick={() => setView(item)}>{item === "inbox" ? "RECEIVED" : "SENT"}</button>)}</div>
    <ResourceError error={offers.error} retry={offers.refetch} />{offers.isPending && <p>Loading offers…</p>}{offers.data && !offers.data.offers.length && <p className={s.notice}>No {view === "inbox" ? "received" : "sent"} offers yet.</p>}
    {offers.data?.offers.map(item => <article className={s.panel} key={item.id}><h3>{view === "inbox" ? "FROM" : "TO"} {offers.data.names[(view === "inbox" ? item.fromAddress : item.toAddress).toLowerCase()] || "Player"}</h3><p>{cardName(item.offeredCardId)} → {cardName(item.requestedCardId)}</p><small>{item.status.toUpperCase()} · {new Date(item.createdAt).toLocaleDateString()}</small>{item.status === "pending" && <div className={s.stack}>{view === "inbox" && <><p className={s.notice}>{item.requestedCardId ? `Accepting transfers your ${cardName(item.requestedCardId)} to this player.` : "This is a gift. No card leaves your collection."}</p><button className={`${s.action} ${s.primary}`} disabled={busy || !!item.requestedCardId && !account.owned.includes(item.requestedCardId)} onClick={() => void mutate({ address: account.address, tradeId: item.id, action: "accept" }, "PATCH")}>ACCEPT {item.requestedCardId ? "EXCHANGE" : "GIFT"}</button></>}<button className={s.action} disabled={busy} onClick={() => void mutate({ address: account.address, tradeId: item.id, action: view === "inbox" ? "decline" : "cancel" }, "PATCH")}>{view === "inbox" ? "DECLINE" : "CANCEL OFFER"}</button></div>}</article>)}
    <button className={s.action} onClick={() => void offers.refetch()}>REFRESH OFFERS</button>
    {message && <p role="status" className={s.notice}>{message}</p>}
  </ServiceGate>;
}
