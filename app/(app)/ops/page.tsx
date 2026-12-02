"use client";

import { useEffect, useState } from "react";
import type { CSSProperties } from "react";
import { useSignMessage } from "wagmi";
import { useAccount } from "wagmi";
import { ConnectButton } from "@rainbow-me/rainbowkit";
import { buildOpsAuthMessage, isOpsAllowed } from "../../lib/admin";
import { AirtimeOpsPanel } from "../../components/AirtimeOpsPanel";

type BalanceResponse = {
  goodBuilders: import("../../lib/goodbuildersMetrics").GoodBuildersMetrics | null;
};

// globals.css locks `html, body { overflow: hidden; height: 100% }` so the
// scaled 1440x823 game frame never scrolls. Ops is an ordinary document page
// that grew past one screen, and it was inheriting that lock: everything below
// the fold was unreachable, with no scrollbar to say so.
//
// Fixed to the viewport rather than `height: 100vh` so it does not depend on
// any ancestor having a resolvable height, and so the address bar collapsing on
// mobile cannot leave a strip of the page permanently out of reach.
const OPS_SHELL: CSSProperties = {
  position: "fixed",
  inset: 0,
  overflowY: "auto",
  WebkitOverflowScrolling: "touch",
  background: "#04070d",
  color: "#e2e8f0",
  fontFamily: "var(--font-space-grotesk), sans-serif",
};

export default function OpsPage() {
  const { address, isConnected } = useAccount();
  const { signMessageAsync } = useSignMessage();
  const [data, setData] = useState<BalanceResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [needsAuth, setNeedsAuth] = useState(false);
  const [authenticating, setAuthenticating] = useState(false);

  const allowed = isOpsAllowed(address);

  useEffect(() => {
    if (!allowed || !address) {
      setData(null);
      setNeedsAuth(false);
      return;
    }

    let cancelled = false;
    setLoading(true);
    setError(null);

    fetch("/api/ops")
      .then(async (res) => {
        if (!res.ok) {
          if (res.status === 401) {
            setNeedsAuth(true);
            return null;
          }
          const body = await res.json().catch(() => ({}));
          throw new Error(body.error ?? "Failed to load ops data");
        }
        setNeedsAuth(false);
        return res.json() as Promise<BalanceResponse>;
      })
      .then((payload) => {
        if (!cancelled && payload) setData(payload);
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(err instanceof Error ? err.message : "Failed to load ops data");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [address, allowed]);

  const handleAuthenticate = async () => {
    if (!address || !allowed) return;
    setAuthenticating(true);
    setError(null);
    try {
      const nonceRes = await fetch(`/api/ops/auth?address=${address}`);
      const nonceBody = await nonceRes.json().catch(() => ({}));
      if (!nonceRes.ok) {
        throw new Error(nonceBody.error ?? "Failed to create auth request");
      }

      const message = buildOpsAuthMessage(address, nonceBody.nonce, nonceBody.issuedAt);
      const signature = await signMessageAsync({ message });

      const verifyRes = await fetch("/api/ops/auth", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ address, signature }),
      });
      const verifyBody = await verifyRes.json().catch(() => ({}));
      if (!verifyRes.ok) {
        throw new Error(verifyBody.error ?? "Authentication failed");
      }

      setNeedsAuth(false);
      setLoading(true);
      const dataRes = await fetch("/api/ops");
      const dataBody = await dataRes.json().catch(() => ({}));
      if (!dataRes.ok) {
        throw new Error(dataBody.error ?? "Failed to load ops data");
      }
      setData(dataBody);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Authentication failed");
    } finally {
      setAuthenticating(false);
      setLoading(false);
    }
  };

  const handleSignOut = async () => {
    await fetch("/api/ops/auth", { method: "DELETE" }).catch(() => {});
    setData(null);
    setNeedsAuth(true);
  };

  if (!isConnected || !address) {
    return (
      <div style={{ ...OPS_SHELL, display: "flex", alignItems: "center", justifyContent: "center", padding: 32 }}>
        <div style={{ width: 420, borderRadius: 12, padding: 24, background: "rgba(10,15,24,0.92)", border: "1px solid rgba(86,164,203,0.24)", textAlign: "center" }}>
          <div style={{ fontSize: 12, fontWeight: 800, color: "#56a4cb", letterSpacing: 2, textTransform: "uppercase" }}>Ops Access</div>
          <h1 style={{ margin: "10px 0 16px", fontSize: 28 }}>Connect admin wallet</h1>
          <div style={{ display: "flex", justifyContent: "center" }}>
            <ConnectButton />
          </div>
        </div>
      </div>
    );
  }

  if (!allowed) {
    return (
      <div style={{ ...OPS_SHELL, display: "flex", alignItems: "center", justifyContent: "center", padding: 32 }}>
        <div style={{ width: 460, borderRadius: 12, padding: 24, background: "rgba(10,15,24,0.92)", border: "1px solid rgba(239,68,68,0.24)", textAlign: "center" }}>
          <div style={{ fontSize: 12, fontWeight: 800, color: "#f87171", letterSpacing: 2, textTransform: "uppercase" }}>Access denied</div>
          <h1 style={{ margin: "10px 0 8px", fontSize: 28 }}>Wallet not allowlisted</h1>
          <p style={{ margin: 0, color: "#94a3b8", lineHeight: 1.6 }}>
            Connected wallet: {address}
          </p>
        </div>
      </div>
    );
  }

  if (needsAuth) {
    return (
      <div style={{ ...OPS_SHELL, display: "flex", alignItems: "center", justifyContent: "center", padding: 32 }}>
        <div style={{ width: 480, borderRadius: 12, padding: 24, background: "rgba(10,15,24,0.92)", border: "1px solid rgba(86,164,203,0.24)", textAlign: "center" }}>
          <div style={{ fontSize: 12, fontWeight: 800, color: "#56a4cb", letterSpacing: 2, textTransform: "uppercase" }}>Ops Access</div>
          <h1 style={{ margin: "10px 0 8px", fontSize: 28 }}>Sign with admin wallet</h1>
          <p style={{ margin: "0 0 18px", color: "#94a3b8", lineHeight: 1.6 }}>
            Connected wallet: {address}
          </p>
          <button
            onClick={() => void handleAuthenticate()}
            disabled={authenticating}
            style={{
              height: 48,
              padding: "0 22px",
              background: "linear-gradient(135deg, #1a3a52, #0f2233)",
              border: "1.5px solid #56a4cb",
              borderRadius: 8,
              cursor: authenticating ? "default" : "pointer",
              color: "#b9e7f4",
              fontWeight: 800,
              fontSize: 13,
              letterSpacing: 1.3,
              textTransform: "uppercase",
              fontFamily: "inherit",
              opacity: authenticating ? 0.7 : 1,
            }}
          >
            {authenticating ? "Awaiting signature..." : "Sign In To Ops"}
          </button>
          {error && <div style={{ marginTop: 12, fontSize: 13, color: "#fca5a5" }}>{error}</div>}
        </div>
      </div>
    );
  }

  if (loading || !data) {
    return (
      <div style={{ ...OPS_SHELL, display: "flex", alignItems: "center", justifyContent: "center", padding: 32 }}>
        <div style={{ fontSize: 15, color: "#94a3b8" }}>{error ?? "Loading ops console..."}</div>
      </div>
    );
  }

  const { goodBuilders } = data;

  const cards = goodBuilders
    ? [
        { label: "Wallets that interacted", value: goodBuilders.wallets.toLocaleString() },
        { label: "GoodDollar-verified", value: goodBuilders.verifiedWallets.toLocaleString() },
        { label: "Onboarded", value: goodBuilders.onboarded.toLocaleString() },
        { label: "Active in the last 7 / 30 days", value: `${goodBuilders.activeLast7d} / ${goodBuilders.activeLast30d}` },
        { label: "Transactions", value: goodBuilders.transactions.toLocaleString() },
        { label: "G$ transfers", value: goodBuilders.gdTransfers.toLocaleString() },
        { label: "G$ volume", value: `${goodBuilders.gdVolume.toLocaleString(undefined, { maximumFractionDigits: 18 })} G$` },
      ]
    : [];

  return (
    <div style={{ ...OPS_SHELL, padding: "40px 32px 64px" }}>
      <div style={{ maxWidth: 720, margin: "0 auto" }}>
        <div style={{ display: "flex", justifyContent: "space-between", gap: 20, alignItems: "flex-end", marginBottom: 20 }}>
          <h1 style={{ margin: 0, fontSize: 28, fontWeight: 900 }}>GoodDollar — on-chain usage</h1>
          <button
            onClick={() => void handleSignOut()}
            style={{
              background: "rgba(255,255,255,0.03)",
              border: "1px solid rgba(255,255,255,0.12)",
              borderRadius: 8,
              color: "#94a3b8",
              padding: "8px 12px",
              cursor: "pointer",
              fontFamily: "inherit",
              fontSize: 12,
              fontWeight: 700,
              letterSpacing: 1,
              textTransform: "uppercase",
            }}
          >
            Sign Out
          </button>
        </div>

        {goodBuilders ? (
          <>
            <p style={{ fontSize: 13, color: "#94a3b8", lineHeight: 1.6 }}>
              {goodBuilders.definitionVersion === "goodbuilders-s4-events-v1"
                ? "On-chain figures from Blockscout, calculated using the saved GoodBuilders query rules. Verification and onboarding use historical whitelist events."
                : "Previous on-chain snapshot. Verification and onboarding have not yet been recalculated from historical whitelist events."}
            </p>
            <table style={{ width: "100%", borderCollapse: "collapse", background: "rgba(10,15,24,0.88)", border: "1px solid rgba(0,197,142,0.25)", borderRadius: 12, overflow: "hidden" }}>
              <thead>
                <tr>
                  <th style={{ textAlign: "left", padding: "12px 18px", fontSize: 11, letterSpacing: 1.5, textTransform: "uppercase", color: "#64748b", borderBottom: "1px solid rgba(255,255,255,0.08)" }}>Card</th>
                  <th style={{ textAlign: "right", padding: "12px 18px", fontSize: 11, letterSpacing: 1.5, textTransform: "uppercase", color: "#64748b", borderBottom: "1px solid rgba(255,255,255,0.08)" }}>Value</th>
                </tr>
              </thead>
              <tbody>
                {cards.map((card) => (
                  <tr key={card.label}>
                    <td style={{ padding: "14px 18px", fontSize: 15, borderBottom: "1px solid rgba(255,255,255,0.06)" }}>{card.label}</td>
                    <td style={{ padding: "14px 18px", fontSize: 18, fontWeight: 900, textAlign: "right", borderBottom: "1px solid rgba(255,255,255,0.06)" }}>{card.value}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div style={{ marginTop: 10, fontSize: 12, color: "#64748b" }}>
              Wallets that interacted with our {goodBuilders.contracts} contracts on Celo since {goodBuilders.seasonStart} ·
              measured {new Date(goodBuilders.measuredAt).toLocaleString()}
              {goodBuilders.snapshotBlock ? ` · Celo block ${goodBuilders.snapshotBlock.toLocaleString()}` : ""}
            </div>
          </>
        ) : (
          <div style={{ fontSize: 14, color: "#94a3b8" }}>No measurement saved yet.</div>
        )}

        {goodBuilders?.season && <SeasonTable season={goodBuilders.season} wallets={goodBuilders.wallets} verified={goodBuilders.verifiedWallets} />}

        <AirtimeOpsPanel />
      </div>
    </div>
  );
}

const TH: CSSProperties = { padding: "12px 18px", fontSize: 11, letterSpacing: 1.5, textTransform: "uppercase", color: "#64748b", borderBottom: "1px solid rgba(255,255,255,0.08)" };
const TD: CSSProperties = { padding: "14px 18px", fontSize: 15, borderBottom: "1px solid rgba(255,255,255,0.06)" };

/** This season, from the same snapshot. */
function SeasonTable({ season, wallets, verified }: { season: import("../../lib/goodbuildersMetrics").GoodBuildersSeason; wallets: number; verified: number }) {
  const from = new Date(season.from).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
  const rows = [
    // Same figure as "Wallets that interacted" above, so the two never disagree.
    { label: "Wallets interacted, all time", value: `${wallets.toLocaleString()} · ${verified.toLocaleString()} verified` },
    { label: `GoodDollar users active since ${from}`, value: season.activeVerified.toLocaleString() },
    { label: "Verified for the first time this season", value: season.newlyVerified.toLocaleString() },
    { label: "Onboarded this season", value: season.onboarded.toLocaleString() },
    { label: "Transactions this season", value: season.transactions.toLocaleString() },
    { label: "G$ transfers this season", value: `${season.gdTransfers} · ${Math.round(season.gdVolume).toLocaleString()} G$` },
  ];
  return (
    <div style={{ marginTop: 32 }}>
      <h2 style={{ margin: "0 0 6px", fontSize: 22, fontWeight: 900 }}>This season</h2>
      <p style={{ fontSize: 13, color: "#94a3b8", lineHeight: 1.6, margin: "0 0 12px" }}>
        Since {from}, same on-chain rules as above.
      </p>
      <table style={{ width: "100%", borderCollapse: "collapse", background: "rgba(10,15,24,0.88)", border: "1px solid rgba(86,164,203,0.25)", borderRadius: 12, overflow: "hidden" }}>
        <thead><tr><th style={{ ...TH, textAlign: "left" }}>Card</th><th style={{ ...TH, textAlign: "right" }}>Value</th></tr></thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.label}>
              <td style={TD}>{row.label}</td>
              <td style={{ ...TD, fontSize: 18, fontWeight: 900, textAlign: "right" }}>{row.value}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
