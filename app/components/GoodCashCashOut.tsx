"use client";

import { useState } from "react";
import { useAccount, useWalletClient } from "wagmi";
import { celo } from "wagmi/chains";
import { CashOutButton, GoodCashProvider, type CashOutEvent } from "@goodcash/react";
import { playerFetch } from "../lib/playerFetch";
import { friendlyTxError } from "../lib/txErrors";

// Cash G$ out to a Nigerian bank with GoodCash. Copied from Jara's integration:
// the player's own wallet signs one checked transaction, and GoodCash pays the
// bank. What we record comes from GoodCash's signed webhook, never from the
// events below; those only drive messages on screen. Web only: never MiniPay.

const PUBLISHABLE_KEY = process.env.NEXT_PUBLIC_GOODCASH_KEY ?? "";

/** Only a publishable key may ever reach the browser. */
export function goodCashConfigured(): boolean {
  return PUBLISHABLE_KEY.startsWith("gc_pk_");
}

const THEME = {
  background: "#0b1626",
  surface: "#102337",
  ink: "#e2e8f0",
  accent: "#56a4cb",
  accentInk: "#0b1626",
  highlight: "#fbbf24",
  success: "#4ade80",
  radius: 6,
  mode: "dark" as const,
};

export function GoodCashCashOut({ amountG, label = "CASH OUT G$ TO BANK" }: { amountG?: number; label?: string }) {
  const { address } = useAccount();
  const { data: walletClient } = useWalletClient({ chainId: celo.id });
  const [message, setMessage] = useState<{ text: string; ok: boolean } | null>(null);

  if (!goodCashConfigured() || !address) return null;
  const wallet = address.toLowerCase() as `0x${string}`;

  // GoodCash calls this with the one transaction it has already checked.
  const send = async (tx: { to: `0x${string}`; data: `0x${string}`; from: `0x${string}` }) => {
    setMessage(null);
    try {
      if (!walletClient) throw new Error("Your wallet is still connecting. Please retry.");
      if (walletClient.account.address.toLowerCase() !== wallet || tx.from.toLowerCase() !== wallet) {
        throw new Error("Your wallet changed. Close this and try again.");
      }
      // A little CELO for the fee from GoodDollar's faucet, so G$-only wallets can still cash out.
      await playerFetch("/api/goodcash/gas", { method: "POST" }).catch(() => undefined);
      await walletClient.switchChain({ id: celo.id }).catch(() => undefined);
      return await walletClient.sendTransaction({ account: walletClient.account, chain: celo, to: tx.to, data: tx.data, value: 0n });
    } catch (err) {
      setMessage({ text: err instanceof Error && err.message.startsWith("Your wallet") ? err.message : friendlyTxError(err, "The cash out was not sent."), ok: false });
      throw err;
    }
  };

  const onEvent = (e: CashOutEvent) => {
    if (e.type === "cashout.sent") setMessage({ text: "Sent. Your bank is usually paid within minutes.", ok: true });
    if (e.type === "cashout.paid") setMessage({ text: "Paid to your bank.", ok: true });
    if (e.type === "cashout.failed") setMessage({ text: "That cash out did not finish. Check your bank before trying again.", ok: false });
  };

  return (
    <GoodCashProvider publishableKey={PUBLISHABLE_KEY} theme={THEME}>
      <div style={{ marginTop: 12 }}>
        <CashOutButton
          label={label}
          signer={send}
          wallet={wallet}
          partnerRef={wallet}
          defaultAmountG={amountG && amountG > 0 ? Math.floor(amountG) : undefined}
          onEvent={onEvent}
          style={{ width: "100%", padding: "14px 10px", background: "#102337", border: "1px solid #4ade8070", color: "#4ade80", fontSize: 12, fontWeight: 800, cursor: "pointer", fontFamily: "inherit" }}
        />
        {message && (
          <div role={message.ok ? "status" : "alert"} style={{ fontSize: 10, color: message.ok ? "#4ade80" : "#f87171", marginTop: 6 }}>{message.text}</div>
        )}
        <div style={{ fontSize: 9, color: "#64748b", marginTop: 4, textAlign: "center" }}>Powered by GoodCash · Nigerian banks</div>
      </div>
    </GoodCashProvider>
  );
}
