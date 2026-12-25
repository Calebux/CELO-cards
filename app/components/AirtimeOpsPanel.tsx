"use client";

import { useCallback, useEffect, useState } from "react";
import type { CSSProperties } from "react";

type Row = {
  id: string; address: string; milestone: number; amountNgn: number; phoneLast4: string; network: string;
  status: "queued" | "sending" | "pending" | "sent" | "failed" | "waived";
  reference?: string; attempts: number; providerStatus?: string; message?: string;
  createdAt: number; sentAt?: number; identitiesOnPhone: number; hasPhone: boolean;
};
type OpsData = {
  enabled: boolean; provider: string; milestones: { day: number; ngn: number }[];
  dailyCapNgn: number; spentTodayNgn: number; rewards: Row[];
};

const CELL: CSSProperties = { padding: "10px 12px", fontSize: 13, borderBottom: "1px solid rgba(255,255,255,0.06)", verticalAlign: "top" };
const BTN: CSSProperties = {
  padding: "6px 10px", marginRight: 6, borderRadius: 6, cursor: "pointer", fontFamily: "inherit", fontSize: 11,
  fontWeight: 800, letterSpacing: 1, textTransform: "uppercase", background: "rgba(86,164,203,0.1)",
  border: "1px solid rgba(86,164,203,0.45)", color: "#b9e7f4",
};
const STATUS_COLOR: Record<Row["status"], string> = {
  queued: "#fbbf24", sending: "#7dd3fc", pending: "#7dd3fc", sent: "#4ade80", failed: "#f87171", waived: "#64748b",
};

/** Ops queue for streak airtime. Send buys through FalconPay; Check resolves a pending purchase. */
export function AirtimeOpsPanel() {
  const [data, setData] = useState<OpsData | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    const res = await fetch("/api/airtime/ops", { cache: "no-store" }).catch(() => null);
    if (!res) { setError("Couldn't reach the airtime queue."); return; }
    const body = await res.json().catch(() => null);
    if (!res.ok) { setError(body?.error ?? "Couldn't load the airtime queue."); return; }
    setData(body as OpsData); setError("");
  }, []);
  useEffect(() => { void load(); }, [load]);

  const act = async (action: "send" | "check" | "waive", row: Row) => {
    if (busy) return;
    setBusy(row.id); setError("");
    try {
      const res = await fetch("/api/airtime/ops", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action, id: row.id }),
      });
      const body = await res.json().catch(() => null);
      await load();
      // After the reload, which clears the error line.
      if (!res.ok) setError(body?.error ?? `${action} failed`);
    } finally {
      setBusy(null);
    }
  };

  const open = data?.rewards.filter((r) => r.status !== "sent" && r.status !== "waived") ?? [];
  const sentNgn = data?.rewards.filter((r) => r.status === "sent").reduce((n, r) => n + r.amountNgn, 0) ?? 0;

  return (
    <div style={{ marginTop: 40 }}>
      <h2 style={{ margin: "0 0 6px", fontSize: 22, fontWeight: 900 }}>Airtime streak rewards</h2>
      {data && (
        <p style={{ fontSize: 13, color: "#94a3b8", lineHeight: 1.6, margin: "0 0 12px" }}>
          Programme {data.enabled ? <b style={{ color: "#4ade80" }}>on</b> : <b style={{ color: "#f87171" }}>off</b>} ·
          FalconPay {data.provider} · ladder {data.milestones.map((m) => `day ${m.day} ₦${m.ngn}`).join(", ")} ·
          today ₦{data.spentTodayNgn.toLocaleString()} of ₦{data.dailyCapNgn.toLocaleString()} cap ·
          ₦{sentNgn.toLocaleString()} sent in total · {open.length} to handle
        </p>
      )}
      {error && <div style={{ marginBottom: 10, fontSize: 13, color: "#fca5a5" }}>{error}</div>}
      {data && data.rewards.length === 0 && <div style={{ fontSize: 14, color: "#94a3b8" }}>No rewards claimed yet.</div>}
      {data && data.rewards.length > 0 && (
        <table style={{ width: "100%", borderCollapse: "collapse", background: "rgba(10,15,24,0.88)", border: "1px solid rgba(251,191,36,0.25)", borderRadius: 12, overflow: "hidden" }}>
          <thead>
            <tr>{["Player", "Reward", "Phone", "Status", ""].map((h) => (
              <th key={h} style={{ ...CELL, textAlign: "left", fontSize: 11, letterSpacing: 1.5, textTransform: "uppercase", color: "#64748b" }}>{h}</th>
            ))}</tr>
          </thead>
          <tbody>
            {data.rewards.map((r) => (
              <tr key={r.id}>
                <td style={CELL}>
                  <div style={{ fontFamily: "monospace", fontSize: 12 }}>{r.address.slice(0, 6)}…{r.address.slice(-4)}</div>
                  <div style={{ fontSize: 11, color: "#64748b" }}>{new Date(r.createdAt).toLocaleString()}</div>
                </td>
                <td style={CELL}>₦{r.amountNgn} · {r.milestone === 1 ? "welcome" : `day ${r.milestone}`}</td>
                <td style={CELL}>
                  {r.network.toUpperCase()} ···{r.phoneLast4}
                  {r.identitiesOnPhone > 1 && <div style={{ fontSize: 11, color: "#f87171" }}>⚠ {r.identitiesOnPhone} identities use this number</div>}
                </td>
                <td style={CELL}>
                  <b style={{ color: STATUS_COLOR[r.status] }}>{r.status}</b>
                  {r.reference && <div style={{ fontSize: 11, color: "#64748b", fontFamily: "monospace" }}>{r.reference}</div>}
                  {r.message && r.status !== "sent" && <div style={{ fontSize: 11, color: "#94a3b8" }}>{r.message}</div>}
                </td>
                <td style={{ ...CELL, whiteSpace: "nowrap" }}>
                  {(r.status === "queued" || r.status === "failed") && r.hasPhone && (
                    <button style={{ ...BTN, borderColor: "#fbbf24", color: "#fbbf24" }} disabled={busy !== null} onClick={() => void act("send", r)}>
                      {busy === r.id ? "…" : r.status === "failed" ? "Retry" : "Send"}
                    </button>
                  )}
                  {(r.status === "pending" || r.status === "sending") && (
                    <button style={BTN} disabled={busy !== null} onClick={() => void act("check", r)}>{busy === r.id ? "…" : "Check"}</button>
                  )}
                  {(r.status === "queued" || r.status === "failed") && (
                    <button style={{ ...BTN, color: "#94a3b8", borderColor: "rgba(255,255,255,0.15)" }} disabled={busy !== null} onClick={() => void act("waive", r)}>Waive</button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
