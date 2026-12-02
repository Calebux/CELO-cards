"use client";

import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { usePortraitAccount } from "./usePortraitAccount";
import { portraitRequest, usePortraitResource } from "./portraitApi";
import { AIRTIME_NETWORKS, claimLabel, nextClaimable, streakHint, type AirtimeView } from "../lib/airtimeShared";
import s from "./hub.module.css";

/** Airtime for playing on consecutive days. Renders nothing while the programme is off. */
export default function PortraitAirtimeStreak() {
  const account = usePortraitAccount();
  const client = useQueryClient();
  const view = usePortraitResource<AirtimeView>("/api/airtime");
  const [phone, setPhone] = useState("");
  const [network, setNetwork] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const data = view.data;
  if (!data?.enabled) return null;
  const claimable = nextClaimable(data);

  return <section className={s.panel} aria-label="Airtime streak">
    <div className={s.sectionTitle} style={{ margin: "0 0 10px" }}><h2>🔥 AIRTIME STREAK</h2><span>DAY {data.streak.count}</span></div>
    <div style={{ display: "flex", gap: 8, marginBottom: 10 }}>
      {data.milestones.map((m) => <div key={m.day} style={{ flex: 1, textAlign: "center", padding: "8px 4px", borderRadius: 4, border: `1px solid ${m.reached ? "#fbbf24" : "#56a4cb44"}`, background: m.reached ? "#fbbf2414" : "transparent" }}>
        <div style={{ fontSize: 13, fontWeight: 800, color: m.reached ? "#fbbf24" : "#b9e7f4" }}>₦{m.ngn}</div>
        <div style={{ fontSize: 9, letterSpacing: 1, color: "#8396aa" }}>DAY {m.day}</div>
        {m.claim && <div style={{ fontSize: 9, marginTop: 3, color: m.claim.status === "sent" ? "#4ade80" : "#a0b4c7" }}>{claimLabel(m.claim.status)}</div>}
      </div>)}
    </div>
    <p className={s.notice} style={{ margin: "6px 0" }}>{streakHint(data)}</p>
    {claimable && <form onSubmit={async (event) => {
      event.preventDefault(); if (busy || !account.address) return;
      setBusy(true); setError(""); setMessage("");
      try {
        await portraitRequest("/api/airtime", { address: account.address, milestone: claimable.day, phone, network });
        setMessage(`₦${claimable.ngn} airtime is on its way. It can take up to a day.`);
        setPhone("");
        await client.invalidateQueries({ queryKey: ["portrait-resource", account.address?.toLowerCase(), "/api/airtime"] });
      } catch (e) { setError(e instanceof Error ? e.message : "Couldn't collect your reward."); }
      finally { setBusy(false); }
    }}>
      <p className={s.notice} style={{ margin: "8px 0" }}>Collect ₦{claimable.ngn} airtime. Nigerian numbers only, for GoodDollar-verified players. Your number is used only to send this airtime.</p>
      <label className={s.field} style={{ marginBottom: 8 }}><input inputMode="tel" autoComplete="tel" placeholder="0803 123 4567" value={phone} onChange={(e) => setPhone(e.target.value)} aria-label="Phone number" required /></label>
      <label className={s.field} style={{ marginBottom: 8 }}><select value={network} onChange={(e) => setNetwork(e.target.value)} aria-label="Network" required>
        <option value="" disabled>Choose network</option>
        {AIRTIME_NETWORKS.map((n) => <option key={n.id} value={n.id}>{n.label}</option>)}
      </select></label>
      {error && <p className={s.error} role="alert" style={{ marginTop: 8 }}>{error}</p>}
      <button className={`${s.action} ${s.primary}`} style={{ marginTop: 10 }} disabled={busy}>{busy ? "SAVING…" : `COLLECT ₦${claimable.ngn} AIRTIME`}</button>
    </form>}
    {message && <p className={s.notice} role="status" style={{ color: "#4ade80" }}>{message}</p>}
  </section>;
}
