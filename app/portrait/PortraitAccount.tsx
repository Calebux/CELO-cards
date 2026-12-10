"use client";

import { useEffect, useState } from "react";
import { VerifyButton } from "../components/VerifyButton";
import { usePortraitAccount } from "./usePortraitAccount";
import s from "./hub.module.css";

export function PortraitSignIn() {
  const account = usePortraitAccount();
  if (account.miniPay) return <p className={s.notice} role="status">Connecting to your MiniPay wallet automatically… If your wallet does not appear, reopen this game from MiniPay.</p>;
  return <>
    <button className={`${s.action} ${s.primary}`} disabled={account.busy} onClick={() => void account.signIn()}>{account.busy ? "SIGNING IN…" : "SIGN IN"}<span className="material-icons" aria-hidden="true">login</span></button>
    <p className={s.notice}>Continue with email or social login through Web3Auth.</p>
    <button className={s.helpButton} disabled={account.busy} onClick={() => void account.signIn("injected")}>Connect a browser wallet</button>
    {account.error && <p className={s.error} role="alert">{account.error}</p>}
  </>;
}

/**
 * One tap to copy the wallet address, for receiving G$ or pasting it into
 * another app. Web only: MiniPay's review forbids showing addresses.
 */
function CopyAddress({ address }: { address: string }) {
  const [copied, setCopied] = useState<"yes" | "failed" | null>(null);
  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(null), 2500);
    return () => clearTimeout(t);
  }, [copied]);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(address);
      setCopied("yes");
    } catch {
      // Older in-app browsers block the clipboard API: fall back to a hidden field.
      try {
        const field = document.createElement("textarea");
        field.value = address;
        field.setAttribute("readonly", "");
        field.style.position = "fixed";
        field.style.opacity = "0";
        document.body.appendChild(field);
        field.select();
        const ok = document.execCommand("copy");
        field.remove();
        setCopied(ok ? "yes" : "failed");
      } catch {
        setCopied("failed");
      }
    }
  };
  return <>
    <button type="button" className={s.helpButton} onClick={() => void copy()} aria-label="Copy wallet address">
      <span className="material-icons" aria-hidden="true">{copied === "yes" ? "check" : "content_copy"}</span>
      {copied === "yes" ? "Address copied" : "Copy wallet address"}
    </button>
    {copied === "failed" && <p className={s.notice} role="status">Couldn&apos;t copy. Press and hold the address above to copy it.</p>}
  </>;
}

export function PortraitAccount() {
  const account = usePortraitAccount();
  return <section className={s.panel} aria-label="Player account">
    <h2>{account.connected ? "YOUR WALLET" : "YOUR ARENA. YOUR ACCOUNT."}</h2>
    {!account.connected ? <PortraitSignIn /> : <>
      <p className={s.walletAddress}>{account.playerName || "PLAYER"}{!account.miniPay && <small>{account.address}</small>}</p>
      {!account.miniPay && account.address && <CopyAddress address={account.address} />}
      <div className={`${s.balances} ${account.miniPay ? s.stableBalances : ""}`}>{account.miniPay ? account.stableBalances.map(coin => <div key={coin.key}><strong>{coin.display}</strong><span>{coin.symbol}</span></div>) : <><div><strong>{account.gdollarBalance}</strong><span>G$</span></div><div><strong>{account.celoBalance}</strong><span>CELO</span></div></>}</div>
      {!account.miniPay && <div className={s.verification}>
        <span className="material-icons" aria-hidden="true">{account.verified ? "verified_user" : "fingerprint"}</span>
        <div><strong>{account.verified ? "GOODDOLLAR VERIFIED" : "GOODDOLLAR VERIFICATION"}</strong><p>{account.verificationError ? "Verification status unavailable. Refresh to retry." : account.verified === undefined ? "Checking your identity…" : account.verified ? "Your wallet is linked to a verified identity." : "Verify your identity to access GoodDollar benefits."}</p></div>
      </div>}
      {!account.miniPay && account.verified === false && <VerifyButton onError={account.setError} style={{ width: "100%", minHeight: 48 }} />}
      <div className={s.accountActions}><button onClick={() => void account.refresh()}>Refresh account</button>{!account.miniPay && <button onClick={() => void account.disconnect()}>Sign out</button>}</div>
      {account.error && <p role="alert" className={s.error}>{account.error}</p>}
    </>}
  </section>;
}

export function PortraitNameForm() {
  const account = usePortraitAccount();
  const [name, setName] = useState(account.playerName);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  useEffect(() => { setName(account.playerName); setMessage(""); setError(""); }, [account.playerName, account.address]);
  return <form className={s.panel} onSubmit={async event => {
    event.preventDefault(); if (busy) return;
    setBusy(true); setMessage(""); setError("");
    try { await account.saveName(name.trim()); setMessage("Player name saved."); }
    catch (e) { setError(e instanceof Error ? e.message : "Couldn't save your name."); }
    finally { setBusy(false); }
  }}>
    <label className={s.field}>PLAYER NAME<input value={name} minLength={2} maxLength={20} pattern="[a-zA-Z0-9_]+" required onChange={event => { setName(event.target.value); setMessage(""); }} autoComplete="off" /></label>
    <p className={s.notice}>2–20 letters, numbers or underscores. Saved to your signed-in account.</p>
    <button className={s.action} disabled={!account.connected || busy || !account.serviceReady}>{busy ? "SAVING…" : "SAVE NAME"}</button>
    {!account.connected && <p className={s.notice}>Sign in to edit your profile.</p>}
    {account.connected && !account.serviceReady && <p className={s.notice}>{account.serviceError || "Checking account service…"}</p>}
    {message && <p role="status" className={s.notice}>{message}</p>}{error && <p role="alert" className={s.error}>{error}</p>}
  </form>;
}
