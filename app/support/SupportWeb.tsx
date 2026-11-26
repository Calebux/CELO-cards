"use client";

import { useEffect, useRef, useState } from "react";
import { type Address } from "viem";
import PortraitWebProviders from "../portrait/PortraitWebProviders";
import { PortraitSignIn } from "../portrait/PortraitAccount";
import { usePortraitAccount } from "../portrait/usePortraitAccount";
import { usePortraitSound } from "../portrait/usePortraitSound";
import { VerifyButton } from "../components/VerifyButton";
import { ACTION_ORDER_RECIPIENT, FLOW_URL, flowAllocation } from "../lib/flowstate";
import { useFlowVote } from "./useFlowVote";
import s from "./support.module.css";

function Icon({ name }: { name: string }) { return <span className="material-icons" aria-hidden="true">{name}</span>; }
function VotePanel({ address }: { address: Address }) {
  const vote = useFlowVote(address);
  const [editing, setEditing] = useState(false);
  const panel = useRef<HTMLElement>(null);
  const reviewHeading = useRef<HTMLHeadingElement>(null);
  const receiptHeading = useRef<HTMLHeadingElement>(null);
  const allocation = vote.snapshot ? flowAllocation(vote.snapshot) : null;
  useEffect(() => { if (window.innerWidth <= 760) panel.current?.scrollIntoView({ block: "start" }); }, []);
  useEffect(() => {
    if (vote.review) {
      reviewHeading.current?.focus({ preventScroll: true });
      reviewHeading.current?.parentElement?.scrollIntoView({ block: "start" });
    }
  }, [vote.review]);
  useEffect(() => { if (vote.pending || vote.confirmed) receiptHeading.current?.focus(); }, [vote.pending, vote.confirmed]);
  const active = !!vote.snapshot && vote.snapshot.verified && vote.snapshot.recipientActive && vote.snapshot.votingPower > 0n;
  const submitted = vote.pending ?? vote.confirmed;
  return <section ref={panel} className={s.panel} aria-label="Your Flowstate ballot">
    <div className={s.panelHeading}><h2>YOUR VOTE. YOUR WALLET.</h2><Icon name="how_to_vote" /></div>
    <p className={s.address}>{address}</p>
    {vote.error && <p role="alert" className={s.error}>{vote.error}</p>}
    <p role="status" className={s.status}>{vote.busy || vote.notice}</p>
    {!vote.snapshot && <><p className={s.copy}>Checking verification, voting rights and your existing ballot.</p><button className={s.secondary} disabled={!!vote.busy} onClick={vote.refresh}>Retry status check</button></>}
    {vote.snapshot && !vote.pending && !vote.confirmed && <>
      {allocation && allocation.current > 0n && <div className={s.alreadyVoted} role="status"><Icon name="verified" /><div><h3>You’ve already voted for Action Order</h3><p>{String(allocation.current)} vote{allocation.current === 1n ? "" : "s"} currently allocated from this wallet. Thank you for your support—you don’t need to vote again.</p></div></div>}
      <div className={s.steps}><span data-done={vote.snapshot.verified}><b>01</b>VERIFY</span><span data-done={vote.snapshot.votingPower > 0n}><b>02</b>ACTIVATE</span><span data-done={!!allocation && allocation.current > 0n}><b>03</b>VOTE</span></div>
      {!vote.snapshot.verified ? <><h3>VERIFY YOUR GOODDOLLAR IDENTITY</h3><p className={s.copy}>Use the same wallet you signed into Action Order with. Verification lets Flowstate check your community voting eligibility.</p><VerifyButton returnTo={typeof window !== "undefined" ? `${window.location.origin}/support` : undefined} onError={() => vote.refresh()} style={{ width: "100%" }} /><button className={s.textButton} disabled={!!vote.busy} onClick={vote.refresh}>I’ve verified · refresh status</button></>
        : vote.snapshot.votingPower === 0n ? <><h3>ACTIVATE YOUR COMMUNITY VOTES</h3><p className={s.copy}>You’re GoodDollar verified. Claim your voting rights for GoodBuilders Season 5{vote.metadata ? ` (${vote.metadata.communityVotes} community votes)` : ""}.</p><p className={s.note}>This signs a message proving you control this wallet. It registers your voting rights; you choose and confirm your ballot next.</p><button className={s.primary} disabled={!!vote.busy || !vote.metadata || !vote.snapshot.recipientActive} onClick={vote.claim}>Activate voting rights<Icon name="arrow_forward" /></button></>
        : !vote.snapshot.recipientActive ? <p className={s.error}>Action Order is not accepting votes in this council right now.</p>
        : allocation && <>
          <div className={s.numbers}><span>YOUR VOTING POWER<b>{String(vote.snapshot.votingPower)}</b></span><span>FOR ACTION ORDER<b>{String(allocation.current)}</b></span><span>OTHER PROJECTS<b>{String(allocation.otherTotal)}</b></span></div>
          {vote.review ? <div className={s.review}>
            <p className={s.eyebrow}>REVIEW BEFORE YOU CONFIRM</p><h3 tabIndex={-1} ref={reviewHeading}>{vote.review.amount} VOTE{vote.review.amount === "1" ? "" : "S"} FOR ACTION ORDER</h3>
            <p className={s.copy}>Your Action Order allocation changes from <b>{String(allocation.current)}</b> to <b>{vote.review.amount}</b>. Votes already assigned to other projects stay in place.</p>
            <dl><div><dt>Council</dt><dd>GoodBuilders Season 5</dd></div><div><dt>Network</dt><dd>Celo</dd></div><div><dt>Estimated network fee</dt><dd>{Number(vote.review.fee).toPrecision(3)} CELO</dd></div></dl>
            <p className={s.note}>The final network fee can vary. This transaction updates your ballot; it does not transfer G$ to the project.</p>
            <button className={s.primary} disabled={!!vote.busy} onClick={vote.submit}>Confirm {vote.review.amount} vote{vote.review.amount === "1" ? "" : "s"}<Icon name="how_to_vote" /></button><button className={s.textButton} disabled={!!vote.busy} onClick={vote.cancelReview}>Edit allocation</button>
          </div> : allocation.current > 0n && !editing ? <button className={s.secondary} disabled={!!vote.busy} onClick={() => setEditing(true)}>Update my vote<Icon name="edit" /></button> : <>
            <label className={s.field}>VOTES FOR ACTION ORDER<input inputMode="numeric" type="text" pattern="[0-9]*" maxLength={29} value={vote.amount} disabled={!!vote.busy} onChange={e => vote.setAmount(e.target.value)} aria-describedby="vote-budget" /></label>
            <p className={s.note} id="vote-budget">Up to {String(allocation.maximum)} votes available for Action Order while keeping your other allocations.</p>
            {allocation.maximum > 0n && <button className={s.textButton} disabled={!!vote.busy} onClick={() => vote.setAmount(String(allocation.maximum))}>Use available votes ({String(allocation.maximum)})</button>}
            {allocation.maximum === 0n && <p className={s.copy}>Your votes are allocated to other projects. You can edit those allocations on Flowstate, then refresh here.</p>}
            <button className={s.primary} disabled={!!vote.busy || !vote.metadata || allocation.maximum === 0n || !/^\d+$/.test(vote.amount) || BigInt(vote.amount) === allocation.current} onClick={vote.prepare}>Review my vote<Icon name="arrow_forward" /></button>
          </>}
          {allocation.other.length > 0 && <details className={s.existing}><summary>Your other project votes</summary>{allocation.other.map(item => <div key={item.recipient}><span>{vote.metadata?.recipients.find(r => r.address.toLowerCase() === item.recipient.toLowerCase())?.name || `${item.recipient.slice(0, 8)}…${item.recipient.slice(-4)}`}</span><b>{String(item.amount)}</b></div>)}</details>}
        </>}
    </>}
    {submitted && <div className={s.receipt}><Icon name={vote.confirmed ? "verified" : "hourglass_top"} /><h3 ref={receiptHeading} tabIndex={-1}>{vote.confirmed ? "YOUR SUPPORT IS ONCHAIN." : "YOUR VOTE IS ON ITS WAY."}</h3><p>{submitted.amount} vote{submitted.amount === "1" ? "" : "s"} for Action Order · {vote.confirmed ? "Confirmed" : "Awaiting confirmation"}</p><a href={`https://celoscan.io/tx/${submitted.hash}`} target="_blank" rel="noopener noreferrer">View transaction ↗</a>{vote.pending && <button className={s.primary} disabled={!!vote.busy} onClick={vote.checkPending}>Check submitted vote</button>}{vote.confirmed && <a className={s.primary} href="/">Back to the arena<Icon name="sports_martial_arts" /></a>}</div>}
    <div className={s.utilities}><button disabled={!!vote.busy} onClick={vote.refresh}>Refresh status</button><a href={FLOW_URL} target="_blank" rel="noopener noreferrer">View on Flowstate ↗</a></div>
    {active && !submitted && <p className={s.footnote}>Voting is optional. Your ballot can be updated later on Flowstate.</p>}
  </section>;
}

function SupportContent() {
  const account = usePortraitAccount();
  const { onTap } = usePortraitSound();
  return <div className={s.shell} onClickCapture={onTap}>
    <header className={s.header}><a href="/" aria-label="Back to Action Order"><Icon name="arrow_back" />ACTION ORDER</a><span>COMMUNITY / GOODBUILDERS S5</span></header>
    <div className={s.layout}><section className={s.hero}>
      <p className={s.eyebrow}>BUILT FOR THE PLAYERS. BACKED BY YOU.</p><h1>BACK YOUR<br /><em>ARENA.</em></h1><p className={s.intro}>Help Action Order grow with your GoodBuilders vote.</p>
      <div className={s.art}><img src="/new-assets/fighters-energy-sm.webp" alt="Action Order fighters" /><span><Icon name="how_to_vote" />YOUR VOICE. OUR NEXT CHAPTER.</span></div>
      <p className={s.copy}>Community support helps fund development and player bounties. Vote with the wallet you already use here.</p><p className={s.footnote}>There’s no purchase required. Casting a vote has a Celo network fee; you’ll see an estimate before confirming. Voting does not unlock or guarantee a bounty.</p>
    </section><div className={s.right}>{account.connected && account.address ? <VotePanel key={account.address.toLowerCase()} address={account.address} /> : <section className={s.panel}><p className={s.eyebrow}>YOUR ACTION ORDER ACCOUNT</p><h2>SIGN IN TO SUPPORT</h2><p className={s.copy}>Continue with your existing email, social login or browser wallet.</p><PortraitSignIn /></section>}
      <details className={s.details}><summary>About this vote</summary><p>Voting rights are tied to your verified GoodDollar identity. If you’ve already claimed them with another linked wallet, use that wallet on Flowstate.</p><p>We only update your Action Order allocation. Other project votes stay in place.</p><p>No purchase is required. Casting a vote has a Celo network fee, shown before confirmation. Voting does not unlock or guarantee a bounty.</p><p className={s.address}>Action Order recipient: {ACTION_ORDER_RECIPIENT}</p></details>
    </div></div>
  </div>;
}
export default function SupportWeb() { return <PortraitWebProviders><SupportContent /></PortraitWebProviders>; }
