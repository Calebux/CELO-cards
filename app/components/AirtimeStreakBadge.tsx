"use client";

import { useCallback, useEffect, useState } from "react";
import type { CSSProperties } from "react";
import { useAccount } from "wagmi";
import { playerFetch } from "../lib/playerFetch";
import { AIRTIME_NETWORKS, claimLabel, nextClaimable, streakHint, type AirtimeView } from "../lib/airtimeShared";

const INPUT: CSSProperties = {
  width: "100%", height: 38, background: "#050812", color: "#e2eff8", border: "1px solid rgba(86,164,203,0.4)",
  borderRadius: 4, padding: "0 10px", fontSize: 14, fontFamily: "inherit", boxSizing: "border-box",
};

/** Airtime streak chip + panel for the landscape game. Renders nothing while the programme is off. */
export function AirtimeStreakBadge({ style }: { style?: CSSProperties }) {
  const { address } = useAccount();
  const [view, setView] = useState<AirtimeView | null>(null);
  const [open, setOpen] = useState(false);
  const [phone, setPhone] = useState("");
  const [network, setNetwork] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");

  const load = useCallback(async () => {
    if (!address) { setView(null); return; }
    const res = await fetch(`/api/airtime?address=${address.toLowerCase()}`, { cache: "no-store" }).catch(() => null);
    if (res?.ok) setView(await res.json() as AirtimeView);
  }, [address]);
  useEffect(() => { void load(); }, [load]);

  if (!view?.enabled) return null;
  const claimable = nextClaimable(view);

  const collect = async () => {
    if (!claimable || !address || busy) return;
    setBusy(true); setError(""); setMessage("");
    try {
      const res = await playerFetch("/api/airtime", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ address, milestone: claimable.day, phone, network }),
      });
      const data = await res.json().catch(() => ({})) as { error?: string };
      if (!res.ok) throw new Error(data.error ?? "Couldn't collect your reward.");
      setMessage(`₦${claimable.ngn} airtime is on its way. It can take up to a day.`);
      setPhone("");
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't collect your reward.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div style={{ zIndex: 12, ...style }}>
      <button
        onClick={() => setOpen((v) => !v)}
        style={{
          display: "flex", alignItems: "center", gap: 8, padding: "8px 14px", cursor: "pointer", fontFamily: "inherit",
          background: claimable ? "rgba(251,191,36,0.14)" : "rgba(10,15,28,0.85)",
          border: `1px solid ${claimable ? "#fbbf24" : "rgba(249,115,22,0.45)"}`, borderRadius: 6,
        }}
      >
        <span style={{ fontSize: 14 }}>🔥</span>
        <span style={{ fontSize: 11, fontWeight: 800, letterSpacing: 1.4, color: claimable ? "#fbbf24" : "#f97316", textTransform: "uppercase" }}>
          {claimable ? `Collect ₦${claimable.ngn} airtime` : `Day ${view.streak.count} streak`}
        </span>
      </button>

      {open && (
        <div style={{ marginTop: 8, width: 320, padding: 16, background: "rgba(10,15,28,0.96)", border: "1px solid rgba(86,164,203,0.35)", borderRadius: 8, boxShadow: "0 0 30px rgba(0,0,0,0.5)" }}>
          <div style={{ fontSize: 10, fontWeight: 800, letterSpacing: 2, color: "#f97316", textTransform: "uppercase", marginBottom: 10 }}>Airtime streak</div>
          <div style={{ display: "flex", gap: 8, marginBottom: 10 }}>
            {view.milestones.map((m) => (
              <div key={m.day} style={{ flex: 1, textAlign: "center", padding: "7px 4px", borderRadius: 4, border: `1px solid ${m.reached ? "#fbbf24" : "rgba(86,164,203,0.3)"}`, background: m.reached ? "rgba(251,191,36,0.08)" : "transparent" }}>
                <div style={{ fontSize: 14, fontWeight: 800, color: m.reached ? "#fbbf24" : "#b9e7f4" }}>₦{m.ngn}</div>
                <div style={{ fontSize: 9, letterSpacing: 1, color: "#8396aa" }}>DAY {m.day}</div>
                {m.claim && <div style={{ fontSize: 9, marginTop: 3, color: m.claim.status === "sent" ? "#4ade80" : "#a0b4c7" }}>{claimLabel(m.claim.status)}</div>}
              </div>
            ))}
          </div>
          <div style={{ fontSize: 11, lineHeight: 1.6, color: "#a0b4c7", marginBottom: claimable ? 10 : 0 }}>{streakHint(view)}</div>

          {claimable && (
            <>
              <div style={{ fontSize: 10, lineHeight: 1.6, color: "#8396aa", marginBottom: 8 }}>
                Nigerian numbers only, for GoodDollar-verified players. Your number is used only to send this airtime.
              </div>
              <input style={INPUT} inputMode="tel" autoComplete="tel" placeholder="0803 123 4567" value={phone} onChange={(e) => setPhone(e.target.value)} aria-label="Phone number" />
              <select style={{ ...INPUT, marginTop: 8 }} value={network} onChange={(e) => setNetwork(e.target.value)} aria-label="Network">
                <option value="" disabled>Choose network</option>
                {AIRTIME_NETWORKS.map((n) => <option key={n.id} value={n.id}>{n.label}</option>)}
              </select>
              <button
                onClick={() => void collect()}
                disabled={busy || !phone || !network}
                style={{
                  width: "100%", height: 40, marginTop: 10, cursor: busy ? "default" : "pointer", fontFamily: "inherit",
                  background: "linear-gradient(135deg, #3a2a08, #1f1604)", border: "1.5px solid #fbbf24", borderRadius: 6,
                  color: "#fbbf24", fontSize: 12, fontWeight: 800, letterSpacing: 1.3, textTransform: "uppercase",
                  opacity: busy || !phone || !network ? 0.6 : 1,
                }}
              >
                {busy ? "Saving…" : `Collect ₦${claimable.ngn} airtime`}
              </button>
            </>
          )}
          {error && <div role="alert" style={{ marginTop: 8, fontSize: 11, color: "#f87171" }}>{error}</div>}
          {message && <div role="status" style={{ marginTop: 8, fontSize: 11, color: "#4ade80" }}>{message}</div>}
        </div>
      )}
    </div>
  );
}
