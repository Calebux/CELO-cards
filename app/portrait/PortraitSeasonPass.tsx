"use client";

import { useEffect, useRef, useState } from "react";
import dynamic from "next/dynamic";
import { createPortal } from "react-dom";
import { usePortraitAccount } from "./usePortraitAccount";
import { PortraitSignIn } from "./PortraitAccount";
import s from "./season-pass.module.css";
import hub from "./hub.module.css";
import { readPassReceipt } from "../lib/seasonPassReceipt";

const SeasonPassModal = dynamic(() => import("../components/SeasonPassModal").then(m => m.SeasonPassModal), { ssr: false });

function usePassStatus() {
  const account = usePortraitAccount();
  const active = !!account.pass?.active && Number(account.pass.expiry) > Date.now();
  const expiry = active ? new Date(account.pass!.expiry!).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" }) : null;
  const remaining = account.pass?.freeGamesLeft;
  const label = !account.connected ? "YOUR TICKET TO THE ARENA" : !account.serviceReady ? "STATUS UNAVAILABLE" : account.passError ? "STATUS UNAVAILABLE" : account.passLoading ? "CHECKING YOUR PASS…" : active ? "PASS ACTIVE" : remaining === 0 ? "PASS REQUIRED FOR LIVE PLAY" : `${remaining ?? 0} FREE MATCH${remaining === 1 ? "" : "ES"} REMAINING`;
  return { account, active, expiry, label };
}

export function SeasonPassTile({ open }: { open: () => void }) {
  const { active, label } = usePassStatus();
  return <button className={s.tile} onClick={open}>
    <span className="material-icons" aria-hidden="true">{active ? "verified" : "local_activity"}</span>
    <span><strong>SEASON PASS</strong><small>{label}</small></span>
  </button>;
}

export function SeasonPassCallout({ open }: { open: () => void }) {
  const { active, expiry, label } = usePassStatus();
  return <button className={s.callout} onClick={open}>
    <span className="material-icons" aria-hidden="true">local_activity</span>
    <span><strong>{label}</strong><small>{active ? `Arena access until ${expiry}` : "Two free live matches, then unlock unlimited Ranked + VS House."}</small></span>
    <span className="material-icons" aria-hidden="true">chevron_right</span>
  </button>;
}

export default function PortraitSeasonPass({ play, enter }: { play: () => void; enter: () => void }) {
  const { account, active, expiry, label } = usePassStatus();
  const [checkout, setCheckout] = useState(false);
  const [dismissedFor, setDismissedFor] = useState<string | null>(null);
  const purchaseButton = useRef<HTMLButtonElement>(null);
  const [hasReceipt, setHasReceipt] = useState(false);
  useEffect(() => {
    try { setHasReceipt(!!account.address && !!readPassReceipt(account.address)); }
    catch { setHasReceipt(false); }
  }, [account.address, checkout, dismissedFor]);
  // Entering Season Pass is purchase intent. Wait for confirmed status, then
  // open checkout once; closing it must leave the overview usable.
  const directCheckout = account.connected && account.serviceReady && !!account.pass && !account.passLoading && !account.passError && !active && dismissedFor !== account.address;
  const closeCheckout = () => {
    setCheckout(false);
    setDismissedFor(account.address ?? null);
    requestAnimationFrame(() => purchaseButton.current?.focus({ preventScroll: true }));
  };
  const purchaseActions = <div className={s.purchaseActions}>
    {hasReceipt && <button className={`${hub.action} ${s.buy}`} onClick={() => setCheckout(true)}>RESUME PASS PAYMENT<span className="material-icons" aria-hidden="true">receipt_long</span></button>}
    {!account.connected ? <div className={hub.panel}><h2>GET YOUR SEASON PASS</h2><PortraitSignIn /></div> : !account.serviceReady ? <p className={hub.notice}>Pass status and purchases are temporarily unavailable. Please try again.</p> : account.passError ? <p role="alert" className={hub.error}>Couldn’t check your pass. <button onClick={() => void account.refreshPass()}>Retry pass status</button></p> : <button ref={purchaseButton} className={`${hub.action} ${s.buy}`} disabled={account.passLoading} onClick={() => setCheckout(true)}>{account.passLoading ? "CHECKING YOUR PASS…" : active ? "VIEW / EXTEND PASS" : "CHOOSE YOUR PASS"}<span className="material-icons" aria-hidden="true">arrow_forward</span></button>}
  </div>;
  return <>
    {!active && purchaseActions}
    <section className={s.pass} aria-label="Arena season pass">
      <img src="/new-assets/fighters-energy-sm.webp" alt="" />
      <div className={s.passTop}><span>ACTION ORDER</span><span className="material-icons" aria-hidden="true">local_activity</span></div>
      <div className={s.passCopy}><p>ARENA ACCESS</p><h2>STAY IN<br />THE FIGHT.</h2><span className={s.badge}>{label}</span></div>
      <div className={s.passBottom}><span>RANKED + VS HOUSE</span><strong>{active ? `UNTIL ${expiry}` : "SEASON PASS"}</strong></div>
    </section>
    <p className={s.intro}>Two matches to find your rhythm. A pass to keep fighting.</p>
    <div className={s.perks}>
      <div><span className="material-icons" aria-hidden="true">all_inclusive</span><span><strong>UNLIMITED ARENA MATCHES</strong><small>Play Ranked and VS House throughout your pass period.</small></span></div>
      <div><span className="material-icons" aria-hidden="true">schedule</span><span><strong>CHOOSE YOUR RUN</strong><small>7, 30 or 90 days. Pay with {account.miniPay ? "USDT, USDC or USDm" : "G$ or CELO"}.</small></span></div>
    </div>
    <p className={hub.notice}>Your first two live matches share one free allowance across Ranked and VS House. Practice stays free.</p>
    {active && purchaseActions}
    {account.connected && account.serviceReady && <button className={hub.action} onClick={enter}>CHOOSE A LIVE MATCH →</button>}
    <button className={hub.helpButton} onClick={play}>BACK TO THE FIGHT · FREE PRACTICE</button>
    {(checkout || directCheckout) && account.connected && (account.serviceReady || hasReceipt) && createPortal(<SeasonPassModal key={account.address} portrait onClose={closeCheckout} onActivated={() => { closeCheckout(); void account.refresh(); }} />, document.body)}
  </>;
}
