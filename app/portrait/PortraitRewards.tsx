"use client";

import { useEffect, useRef, useState } from "react";
import { GoodCashCashOut, goodCashConfigured } from "../components/GoodCashCashOut";
import { useQueryClient } from "@tanstack/react-query";
import type { BountyStanding } from "../lib/bounty";
import type { ClaimableState } from "../lib/houseReward";
import { parkReferralFromUrl, readParkedReferral, clearParkedReferral } from "../lib/referralPark";
import { usePortraitAccount } from "./usePortraitAccount";
import { portraitRequest, usePortraitResource } from "./portraitApi";
import PortraitDailyClaim from "./PortraitDailyClaim";
import s from "./hub.module.css";

export function ServiceGate({ children }: { children: React.ReactNode }) {
  const account = usePortraitAccount();
  if (!account.connected) return <div className={s.panel}><h2>YOUR ARENA RECORD</h2><p>Sign in to save progress and collect earned rewards.</p><button className={`${s.action} ${s.primary}`} disabled={account.busy || account.miniPay} onClick={() => void account.signIn()}>{account.miniPay ? "CONNECTING WALLET…" : "SIGN IN"}</button></div>;
  if (!account.serviceReady) return <div className={s.panel}><h2>{account.serviceLoading ? "CONNECTING…" : "ARENA SERVICES UNAVAILABLE"}</h2><p className={s.notice}>Your saved progress and rewards will appear when the game service is available.</p><button className={s.action} onClick={() => void account.refresh()}>RETRY CONNECTION</button></div>;
  return children;
}

export function ResourceError({ error, retry }: { error: unknown; retry: () => unknown }) {
  return error ? <p className={s.error} role="alert">{error instanceof Error ? error.message : "Couldn’t load this record."} <button onClick={() => void retry()}>Retry</button></p> : null;
}

export function PortraitRewards() {
  const account = usePortraitAccount();
  const client = useQueryClient();
  const board = usePortraitResource<{ paused: boolean; resumesOn: string | null; minPointsToWin: number; day: string; standings: BountyStanding[]; careerPoints: number; you: { points: number; rank: number | null } | null }>("/api/bounty?limit=10");
  const [day, setDay] = useState("");
  const bounty = usePortraitResource<{ day: string; closed: boolean; usd: number; alreadyClaimed: boolean; txHash: string | null }>(`/api/bounty/claim${day ? `?day=${day}` : ""}`);
  const house = usePortraitResource<ClaimableState & { rewardUsd: number; txHash: string | null; bounty: null | { claimable: boolean; reason?: string; amountGdollar: number; txHash: string | null } }>(`/api/house-winner/claim${account.miniPay ? "?minipay=1" : ""}`);
  const locked = useRef(false);
  const [busy, setBusy] = useState("");
  const [message, setMessage] = useState("");
  const claim = async (kind: "bounty" | "house" | "houseBounty" | "welcome" | "login") => {
    if (locked.current || !account.address || !account.serviceReady) return;
    locked.current = true; setBusy(kind); setMessage("");
    try {
      const path = kind === "bounty" ? "/api/bounty/claim" : kind === "house" || kind === "houseBounty" ? "/api/house-winner/claim" : kind === "welcome" ? "/api/welcome-bonus" : "/api/daily-reward";
      const prize = kind === "houseBounty" ? "bounty" : kind === "house" ? "cash" : undefined;
      const result = await portraitRequest<{ txHash?: string; verified?: boolean; alreadySent?: boolean; claimed?: boolean; sent?: boolean }>(path, { address: account.address, day: bounty.data?.day, minipay: account.miniPay, isMiniPay: account.miniPay, ...(prize ? { prize } : {}) });
      setMessage(result.txHash ? "Reward sent. Refresh your wallet balance to see it." : result.alreadySent || result.claimed ? "You have already received this reward." : result.verified === false ? "Complete GoodDollar verification to qualify for the welcome reward." : result.sent ? "Welcome reward sent." : "Claim received. Refresh the reward status before trying again.");
    } catch (e) { setMessage(e instanceof Error ? e.message : "Couldn’t confirm your reward. Refresh its status before retrying."); }
    finally {
      await client.invalidateQueries({ queryKey: ["portrait-resource", account.address?.toLowerCase()] });
      locked.current = false; setBusy("");
    }
  };
  const tx = (hash: string | null | undefined) => hash && /^0x[0-9a-f]{64}$/i.test(hash) ? <a href={`https://celoscan.io/tx/${hash}`} target="_blank" rel="noreferrer">View payment ↗</a> : null;
  const reasons: Record<string, string> = { "no-win": "Complete the Upper Chamber to earn a House result.", "pending-review": "Your House win is recorded and awaiting review.", "already-claimed": "Your House prize has already been claimed.", "pool-empty": "The prize pool is fully claimed.", "points-only": "This run earned points. Cash prizes were paused when you won." };
  return <ServiceGate>
    <PortraitDailyClaim signIn={() => void account.signIn()} />
    <section className={s.panel}><h2>DAILY BOUNTY</h2><p className={s.notice}>Live match points count toward the daily board. Each day closes at 00:00 UTC.</p>
      <ResourceError error={board.error} retry={board.refetch} />
      {board.isPending && <p>Loading standings…</p>}
      {board.data && <><div className={s.stats}><div><strong>{(board.data.careerPoints ?? 0).toLocaleString()}</strong><span>CAREER POINTS</span></div><div><strong>{(board.data.you?.points ?? 0).toLocaleString()}</strong><span>TODAY</span></div></div>
        <p className={s.notice}>{board.data.paused ? `Cash bounty paused.${board.data.resumesOn ? ` Next paying day: ${board.data.resumesOn}.` : ""} Earlier prizes remain claimable.` : `Reach ${board.data.minPointsToWin.toLocaleString()} daily points to qualify. Standings can change until the day closes.`}</p>
        {board.data.standings.map((row, index) => <div className={s.historyRound} key={row.address}><strong>#{index + 1} {row.name || "Player"}</strong><span>{row.points} points</span></div>)}
        {!board.data.standings.length && <p className={s.notice}>No points recorded for today yet.</p>}
      </>}
      <label className={s.field}>PRIZE DAY<input type="date" value={day} max={new Date().toISOString().slice(0, 10)} onChange={e => setDay(e.target.value)} /></label>
      <ResourceError error={bounty.error} retry={bounty.refetch} />
      {bounty.isPending && <p>Checking prizes…</p>}
      {bounty.data && <><p>{bounty.data.day} · {bounty.data.alreadyClaimed ? "Already claimed" : !bounty.data.closed ? "Day still in progress" : bounty.data.usd > 0 ? `$${bounty.data.usd.toFixed(2)} earned · paid in ${account.miniPay ? "USDT" : "G$"}` : "No prize earned for this day"}</p>{tx(bounty.data.txHash)}<button className={`${s.action} ${s.primary}`} disabled={!!busy || bounty.isFetching || !bounty.data.closed || bounty.data.alreadyClaimed || bounty.data.usd <= 0} onClick={() => void claim("bounty")}>{busy === "bounty" ? "CLAIMING…" : "CLAIM BOUNTY"}</button></>}
    </section>
    <section className={s.panel}><h2>HOUSE PRIZE</h2><ResourceError error={house.error} retry={house.refetch} />{house.isPending && <p>Checking House result…</p>}{house.data && <><p>{house.data.claimable ? `$${house.data.rewardUsd} earned · paid in ${account.miniPay ? "USDT" : "G$"}` : reasons[house.data.reason]}</p>{tx(house.data.txHash)}{house.data.claimable && <button className={`${s.action} ${s.primary}`} disabled={!!busy || house.isFetching} onClick={() => void claim("house")}>{busy === "house" ? "CLAIMING…" : "CLAIM HOUSE PRIZE"}</button>}</>}</section>
    {!account.miniPay && house.data?.bounty && <section className={s.panel}><h2>HOUSE BOSS BOUNTY · 150,000 G$</h2>
      <p>{house.data.bounty.reason === "already-claimed" || house.data.bounty.txHash ? `Your ${house.data.bounty.amountGdollar.toLocaleString("en-US")} G$ share has been paid.`
        : house.data.bounty.claimable ? `${house.data.bounty.amountGdollar.toLocaleString("en-US")} G$ share ready to claim.`
        : house.data.bounty.reason === "pending-review" ? "Your bounty win is recorded and awaiting review."
        : house.data.bounty.reason === "pool-empty" ? "The bounty has been fully claimed."
        : `Clear the Upper Chamber on Hard without a rematch for a ${house.data.bounty.amountGdollar.toLocaleString("en-US")} G$ share. 10 shares, first come first served.`}</p>
      {tx(house.data.bounty.txHash)}
      {house.data.bounty.claimable && <button className={`${s.action} ${s.primary}`} disabled={!!busy || house.isFetching} onClick={() => void claim("houseBounty")}>{busy === "houseBounty" ? "CLAIMING…" : "CLAIM BOUNTY SHARE"}</button>}
    </section>}
    {!account.miniPay && <section className={s.panel}><h2>PLAYER BONUSES</h2><p className={s.notice}>Verified web players can check their one-time welcome bonus and daily login reward. These are separate from your daily GoodDollar claim.</p><div className={s.stack}><button className={s.action} disabled={!!busy || !account.verified} onClick={() => void claim("welcome")}>CHECK WELCOME BONUS</button><button className={s.action} disabled={!!busy || !account.verified} onClick={() => void claim("login")}>COLLECT DAILY LOGIN REWARD</button></div></section>}
    {!account.miniPay && goodCashConfigured() && <section className={s.panel}><h2>CASH OUT G$</h2><p className={s.notice}>Send G$ from your wallet to a Nigerian bank account. Your wallet signs once and GoodCash pays your bank, usually within minutes.</p><GoodCashCashOut /></section>}
    {message && <p role="status" className={s.notice}>{message}</p>}
  </ServiceGate>;
}

const ACHIEVEMENTS = [["first_blood", "FIRST BLOOD", "Win a match"], ["warrior", "WARRIOR", "Win 5 matches"], ["veteran", "VETERAN", "Play 10 matches"], ["on_fire", "ON FIRE", "Win 3 in a row"], ["unstoppable", "UNSTOPPABLE", "Win 5 in a row"], ["centurion", "CENTURION", "Earn 1,000 points"], ["legend", "LEGEND", "Earn 5,000 points"], ["iron_will", "IRON WILL", "Win after recording 3 losses"]];

export function PortraitPlayerProgress() {
  const account = usePortraitAccount();
  const client = useQueryClient();
  const streak = usePortraitResource<{ count: number; longestStreak: number; lastCheckIn: string }>("/api/streak");
  const achievements = usePortraitResource<{ unlockedIds: string[] }>("/api/achievements");
  const [busy, setBusy] = useState(false);
  const locked = useRef(false);
  const [message, setMessage] = useState("");
  const act = async (checkIn: boolean) => {
    if (locked.current) return; locked.current = true; setBusy(true); setMessage("");
    try {
      if (checkIn) {
        const data = await portraitRequest<{ bonusPoints: number; wasAlreadyCheckedIn: boolean }>("/api/streak", { address: account.address });
        setMessage(data.wasAlreadyCheckedIn ? "Already checked in today." : `Checked in · +${data.bonusPoints} points`);
      }
      await portraitRequest("/api/achievements", { address: account.address });
      await client.invalidateQueries({ queryKey: ["portrait-resource", account.address?.toLowerCase()] });
      if (!checkIn) setMessage("Achievements updated from your live match record.");
    } catch (e) { setMessage(e instanceof Error ? e.message : "Please retry."); }
    finally { locked.current = false; setBusy(false); }
  };
  return <ServiceGate><section className={s.panel}><h2>DAILY CHECK-IN</h2><ResourceError error={streak.error} retry={streak.refetch} />{streak.isPending && <p>Loading your streak…</p>}{streak.data && <><p>{streak.data.count} day streak · Best: {streak.data.longestStreak}</p><button className={`${s.action} ${s.primary}`} disabled={busy || streak.data.lastCheckIn === new Date().toISOString().slice(0, 10)} onClick={() => void act(true)}>{streak.data.lastCheckIn === new Date().toISOString().slice(0, 10) ? "CHECKED IN TODAY" : "CHECK IN & EARN POINTS"}</button></>}</section>
    <section className={s.panel}><h2>ARENA ACHIEVEMENTS</h2><ResourceError error={achievements.error} retry={achievements.refetch} />{achievements.isPending ? <p>Loading achievements…</p> : achievements.data && <div className={s.achievements}>{ACHIEVEMENTS.map(([id, name, description]) => <div key={id} className={achievements.data.unlockedIds.includes(id) ? s.unlocked : ""}><strong>{name}</strong><small>{description}</small><span>{achievements.data.unlockedIds.includes(id) ? "UNLOCKED" : "LOCKED"}</span></div>)}</div>}<button className={s.action} disabled={busy} onClick={() => void act(false)}>SYNC ACHIEVEMENTS</button></section>{message && <p role="status" className={s.notice}>{message}</p>}</ServiceGate>;
}

export function PortraitReferrals() {
  const account = usePortraitAccount();
  const referral = usePortraitResource<{ code: string; link: string; referredBy: string | null; referrals: string[]; totalBonusEarned: number; counted?: number; pending?: number; status?: string; reward?: { counted: number; perReward: number; towardNext: number; nextRewardG: number | null; paidCount: number; paidG: number } | null }>("/api/referral", !account.miniPay);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  useEffect(() => { if (!account.miniPay) { parkReferralFromUrl(); setCode(readParkedReferral() ?? ""); } }, [account.miniPay]);
  if (account.miniPay) return null;
  return <ServiceGate><section className={s.panel}><h2>BRING YOUR RIVALS</h2><p>Invite a friend. When they verify and finish their first match, you get 100 points and they get 50.</p><ResourceError error={referral.error} retry={referral.refetch} />{referral.isPending && <p>Loading your invite…</p>}{referral.data && <><div className={s.stats}><div><strong>{referral.data.counted ?? referral.data.referrals.length}</strong><span>{referral.data.pending ? `FRIENDS · ${referral.data.pending} ON THE WAY` : "FRIENDS"}</span></div><div><strong>{referral.data.totalBonusEarned}</strong><span>BONUS POINTS</span></div></div>{referral.data.reward && <p className={s.notice}>{referral.data.reward.towardNext}/{referral.data.reward.perReward} friends to your next reward of {referral.data.reward.nextRewardG ? `${referral.data.reward.nextRewardG.toLocaleString()} G$` : "G$"}. Paid to your wallet automatically; cash it out to your bank with GoodCash.{referral.data.reward.paidCount > 0 ? ` ${referral.data.reward.paidG.toLocaleString()} G$ earned so far.` : ""}</p>}<label className={s.field}>YOUR INVITE LINK<input value={referral.data.link} readOnly onFocus={e => e.target.select()} /></label><button className={s.action} onClick={async () => { try { await navigator.clipboard.writeText(referral.data!.link); setMessage("Invite link copied."); } catch { setMessage("Select the invite link above to copy it."); } }}>COPY INVITE LINK</button>{!referral.data.referredBy && <form onSubmit={async e => { e.preventDefault(); if (busy) return; setBusy(true); setMessage(""); try { await portraitRequest("/api/referral", { address: account.address, code }); clearParkedReferral(); await referral.refetch(); setMessage("Invite applied. Verify and finish a match to get your 50 points."); } catch (e) { setMessage(e instanceof Error ? e.message : "Please retry."); } finally { setBusy(false); } }}><label className={s.field}>A FRIEND’S CODE<input value={code} onChange={e => setCode(e.target.value)} minLength={6} maxLength={32} required /></label><button className={s.action} disabled={busy}>APPLY CODE</button></form>}</>}{message && <p role="status" className={s.notice}>{message}</p>}</section></ServiceGate>;
}
