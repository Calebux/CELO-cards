"use client";

import { useCallback, useEffect, useState } from "react";
import type { CSSProperties } from "react";
import dynamic from "next/dynamic";
import { usePathname } from "next/navigation";
import { createPortal } from "react-dom";
import { useReadContract } from "wagmi";
import type { Address } from "viem";
import { playerFetch } from "../lib/playerFetch";
import { ACTION_ORDER_RECIPIENT, FLOW_ABI, FLOW_CHAIN, FLOW_COUNCIL } from "../lib/flowstate";
import { AIRTIME_NETWORKS, WELCOME_MILESTONE, claimLabel, type AirtimeView } from "../lib/airtimeShared";

const SeasonPassModal = dynamic(() => import("./SeasonPassModal").then((m) => m.SeasonPassModal), { ssr: false });

// What a player sees once they are GoodDollar-verified and have claimed G$:
//   1. A pop-up asking them to vote for Action Order in the GoodBuilders Flow
//      Council. It has no close button and stays until the wallet has an
//      on-chain vote for Action Order; Vote now opens the in-game /support page.
//   2. The welcome airtime offer (₦100), in the claim card, for new verifiers
//      who buy a season pass. It never depends on the vote — paying for votes would break GoodBuilders rules.

/** True once this wallet's Flow Council ballot gives Action Order any votes. */
function useVotedForActionOrder(address: string): boolean | undefined {
  const { data, isError } = useReadContract({
    address: FLOW_COUNCIL, abi: FLOW_ABI, functionName: "getVotes", args: [address as Address], chainId: FLOW_CHAIN,
  });
  if (isError) return undefined;
  if (!data) return undefined;
  return data.some((v) => v.recipient.toLowerCase() === ACTION_ORDER_RECIPIENT && v.amount > 0n);
}

export function VotePrompt({ address }: { address: string }) {
  const voted = useVotedForActionOrder(address);
  // Unknown (loading or RPC error) never blocks the page.
  if (voted !== false) return null;

  return (
    <div role="dialog" aria-modal="true" aria-labelledby="ao-vote-title" style={{
      position: "fixed", inset: 0, zIndex: 400, display: "flex", alignItems: "center", justifyContent: "center",
      background: "rgba(3,6,12,0.86)", backdropFilter: "blur(4px)",
    }}>
      <div style={{
        width: 440, maxWidth: "90%", padding: "28px 28px 24px", textAlign: "center",
        background: "linear-gradient(180deg, #0f1a2c, #0a111d)", border: "1.5px solid #fbbf24", borderRadius: 10,
        boxShadow: "0 0 50px rgba(251,191,36,0.18)",
      }}>
        <div style={{ fontSize: 11, fontWeight: 800, letterSpacing: 2.4, color: "#56a4cb", textTransform: "uppercase" }}>G$ claimed ✓</div>
        <h2 id="ao-vote-title" style={{ margin: "12px 0 10px", fontSize: 26, fontWeight: 900, color: "#f2f7fa", letterSpacing: 0.3 }}>
          Vote for Action Order
        </h2>
        <p style={{ margin: 0, fontSize: 14, lineHeight: 1.6, color: "#a9bed0" }}>
          We&apos;re in the GoodBuilders community vote. Your vote keeps G$ rewards, bounties and new fighters coming. It takes a minute, with the wallet you&apos;re using now.
        </p>
        <button autoFocus onClick={() => window.location.assign("/support")} style={{
          width: "100%", height: 48, marginTop: 20, cursor: "pointer", fontFamily: "inherit",
          background: "#fbbf24", border: "none", borderRadius: 8, color: "#1a1305",
          fontSize: 15, fontWeight: 900, letterSpacing: 1.6, textTransform: "uppercase",
        }}>
          Vote now
        </button>
      </div>
    </div>
  );
}

const INPUT: CSSProperties = {
  width: "100%", height: 34, background: "#050812", color: "#e2eff8", border: "1px solid rgba(86,164,203,0.4)",
  borderRadius: 4, padding: "0 10px", fontSize: 13, fontFamily: "inherit", boxSizing: "border-box",
};

/** ₦100 welcome airtime offer. Renders nothing while rewards are off or for people who verified before they began. */
export function WelcomeAirtime({ address, onClaimed }: { address: string; onClaimed?: () => void }) {
  const [view, setView] = useState<AirtimeView | null>(null);
  const [phone, setPhone] = useState("");
  const [network, setNetwork] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [buying, setBuying] = useState(false);
  const portrait = (usePathname() ?? "").startsWith("/portrait");

  const load = useCallback(async () => {
    const res = await fetch(`/api/airtime?address=${address.toLowerCase()}`, { cache: "no-store" }).catch(() => null);
    if (res?.ok) setView(await res.json() as AirtimeView);
  }, [address]);
  useEffect(() => { void load(); }, [load]);

  const welcome = view?.welcome ?? null;
  if (!welcome) return null;
  if (welcome.claim) {
    return <p style={{ fontSize: 10, color: welcome.claim.status === "sent" ? "#4ade80" : "#a0b4c7" }}>
      ₦{welcome.ngn} welcome airtime · {claimLabel(welcome.claim.status)}
    </p>;
  }

  // Portalled: the pop-ups this sits in are transformed or blurred, which would
  // trap the checkout's full-screen overlay inside them.
  const checkout = buying && createPortal(
    <SeasonPassModal portrait={portrait} onClose={() => { setBuying(false); void load(); }} />, document.body,
  );
  if (!welcome.hasPass) {
    return (
      <div style={{ display: "flex", flexDirection: "column", gap: 6, paddingTop: 8, borderTop: "1px solid rgba(251,191,36,0.25)" }}>
        <div style={{ fontSize: 11, fontWeight: 800, color: "#fbbf24", letterSpacing: 0.5 }}>🎁 Buy a season pass, get ₦{welcome.ngn} airtime</div>
        <div style={{ fontSize: 9, lineHeight: "13px", color: "#8396aa" }}>
          For newly verified players. Nigerian numbers only, once per GoodDollar account.
        </div>
        <button onClick={() => setBuying(true)} style={{
          height: 34, cursor: "pointer", fontFamily: "inherit", borderRadius: 6,
          background: "rgba(251,191,36,0.14)", border: "1px solid #fbbf24", color: "#fbbf24",
          fontSize: 11, fontWeight: 800, letterSpacing: 1.3, textTransform: "uppercase",
        }}>
          Get a season pass
        </button>
        {checkout}
      </div>
    );
  }

  const collect = async () => {
    if (busy) return;
    setBusy(true); setError(""); setMessage("");
    try {
      const res = await playerFetch("/api/airtime", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ address, milestone: WELCOME_MILESTONE, phone, network }),
      });
      const data = await res.json().catch(() => ({})) as { error?: string };
      if (!res.ok) throw new Error(data.error ?? "Couldn't collect your airtime.");
      setMessage(`₦${welcome.ngn} airtime is on its way. It can take up to a day.`);
      await load();
      onClaimed?.();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't collect your airtime.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 6, paddingTop: 8, borderTop: "1px solid rgba(251,191,36,0.25)" }}>
      <div style={{ fontSize: 11, fontWeight: 800, color: "#fbbf24", letterSpacing: 0.5 }}>🎁 Collect your ₦{welcome.ngn} airtime</div>
      <div style={{ fontSize: 9, lineHeight: "13px", color: "#8396aa" }}>
        Nigerian numbers only, once per GoodDollar account. Your number is used only to send this airtime.
      </div>
      <input style={INPUT} inputMode="tel" autoComplete="tel" placeholder="0803 123 4567" value={phone} onChange={(e) => setPhone(e.target.value)} aria-label="Phone number" />
      <select style={INPUT} value={network} onChange={(e) => setNetwork(e.target.value)} aria-label="Network">
        <option value="" disabled>Choose network</option>
        {AIRTIME_NETWORKS.map((n) => <option key={n.id} value={n.id}>{n.label}</option>)}
      </select>
      <button onClick={() => void collect()} disabled={busy || !phone || !network} style={{
        height: 34, cursor: busy ? "default" : "pointer", fontFamily: "inherit", borderRadius: 6,
        background: "rgba(251,191,36,0.14)", border: "1px solid #fbbf24", color: "#fbbf24",
        fontSize: 11, fontWeight: 800, letterSpacing: 1.3, textTransform: "uppercase", opacity: busy || !phone || !network ? 0.6 : 1,
      }}>
        {busy ? "Saving…" : `Collect ₦${welcome.ngn} airtime`}
      </button>
      {error && <div role="alert" style={{ fontSize: 10, color: "#f87171" }}>{error}</div>}
      {message && <div role="status" style={{ fontSize: 10, color: "#4ade80" }}>{message}</div>}
      {checkout}
    </div>
  );
}
