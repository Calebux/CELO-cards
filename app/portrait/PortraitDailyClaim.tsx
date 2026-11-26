"use client";

import { useState } from "react";
import { VerifyButton } from "../components/VerifyButton";
import { GDOLLAR_CONNECT_WALLET_DOCS } from "../lib/gooddollar";
import { usePortraitAccount } from "./usePortraitAccount";
import s from "./daily-claim.module.css";

export default function PortraitDailyClaim({ signIn }: { signIn: () => void }) {
  const account = usePortraitAccount();
  const [verificationError, setVerificationError] = useState("");
  const claim = account.dailyClaim;
  if (account.miniPay) return null;
  const available = account.verified && claim.amount !== undefined && claim.amount > 0n;
  const claimed = account.verified && claim.amount === 0n;
  return <section className={s.reward} aria-label="Daily GoodDollar claim">
    <div className={s.heading}><span className={s.coin} aria-hidden="true">G$</span><div><small>DAILY G$</small><h2>{available ? "YOUR G$ IS READY" : claimed ? "TODAY’S G$ CLAIMED" : "YOUR DAILY CLAIM"}</h2></div>{available && <strong className={s.amount}>{claim.display}<small>G$ AVAILABLE</small></strong>}</div>
    {!account.connected ? <><p>Sign in to check and claim your daily GoodDollar.</p><button onClick={signIn}>SIGN IN TO CLAIM <span aria-hidden="true">→</span></button></> : account.verificationError || (account.verified && claim.failed) ? <><p role="status">Couldn’t check your daily G$. Try again.</p><button onClick={() => { void account.refresh(); }}>RETRY CHECK</button></> : account.verified === undefined ? <p role="status">Checking your identity…</p> : !account.verified ? <><p>Verify your identity to unlock your daily GoodDollar claim.</p><VerifyButton label="VERIFY TO CLAIM G$" onError={setVerificationError} style={{ width: "100%", minHeight: 44 }} />{verificationError && <p role="alert">{verificationError}</p>}<a href={GDOLLAR_CONNECT_WALLET_DOCS} target="_blank" rel="noopener noreferrer">Verified with another wallet? Link it.</a></> : claim.signing ? <p role="status">Confirm the claim in your wallet…</p> : claim.pending ? <><p role="status">{claim.receiptError ? "Your claim was submitted. Check its confirmation before trying again." : "Claim submitted. Waiting for confirmation…"}</p>{claim.receiptError && <button onClick={() => void claim.checkReceipt()}>CHECK CLAIM</button>}</> : claimed ? <p role="status">{claim.confirmed ? "Claim confirmed. Your wallet balance has been refreshed." : "You’ve already claimed today. Come back for your next daily claim."}</p> : available ? <>
      <p>You have unclaimed G$. Claim it to your wallet.</p>
      {(claim.error || claim.reverted) && <p role="alert">{claim.error || "Your claim did not complete. You can retry."}</p>}
      <button disabled={!account.serviceReady} onClick={() => void claim.claim()}>CLAIM G$ <span aria-hidden="true">→</span></button>
      {!account.serviceReady && <p>{account.serviceLoading ? "Checking claim availability…" : "Claims are disabled in this practice preview."}</p>}
    </> : <p role="status">Checking your daily G$…</p>}
  </section>;
}
