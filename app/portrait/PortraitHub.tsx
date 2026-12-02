"use client";

import { useEffect, useRef, useState } from "react";
import { CARDS, type Card, type Character } from "../lib/gameData";
import type { RoundResult } from "../lib/combatEngine";
import { usePortraitAccount } from "./usePortraitAccount";
import { PortraitAccount, PortraitNameForm } from "./PortraitAccount";
import { PortraitMatchRecord, PortraitLeaderboard } from "./PortraitRecords";
import s from "./hub.module.css";
import PortraitSeasonPass, { SeasonPassTile, SeasonPassCallout } from "./PortraitSeasonPass";
import PortraitDailyClaim from "./PortraitDailyClaim";
import PortraitAirtimeStreak from "./PortraitAirtimeStreak";
import { PortraitPlayerProgress, PortraitReferrals, PortraitRewards } from "./PortraitRewards";
import PortraitTrading from "./PortraitTrading";
import { PortraitOpenRooms } from "./PortraitMatchLobby";
import type { MatchChoice } from "./usePortraitMatch";
import { formatBountyGdollar, houseBossBountyLive, houseBossCashPaused, HOUSE_BOSS_BOUNTY_PER_WINNER_GDOLLAR, HOUSE_BOSS_BOUNTY_POOL_GDOLLAR, HOUSE_BOSS_BOUNTY_WINNERS } from "../lib/houseRewardConfig";
import PortraitMatchSetup, { type SetupMode } from "./PortraitMatchSetup";

export const HUB_PAGES = ["home", "create", "join", "profile", "collection", "market", "history", "leaderboard", "settings", "tournament", "trade", "season-pass", "rewards", "progress", "referrals"] as const;
export type HubPage = typeof HUB_PAGES[number];
export type PracticeMatch = { id: number; fighter: Character; opponent: Character; won: boolean; rounds: RoundResult[] };
export function isHubPage(page: string): page is HubPage { return HUB_PAGES.some(item => item === page); }
export function HubIcon({ name }: { name: string }) { return <span className="material-icons" aria-hidden="true">{name}</span>; }

export function HubNavigation({ page, navigate }: { page: HubPage; navigate: (page: HubPage) => void }) {
  return <nav className={s.bottomNav} aria-label="Main navigation">{([
    ["home", "home", "Home"], ["create", "sports_martial_arts", "Play"], ["collection", "style", "Cards"], ["profile", "person", "Profile"],
  ] as const).map(([key, icon, label]) => <button key={key} onClick={() => navigate(key)} aria-current={page === key ? "page" : undefined}><HubIcon name={icon} /><span>{label}</span></button>)}</nav>;
}

type Props = {
  page: HubPage; navigate: (page: HubPage) => void; play: () => void; playLive: (choice: MatchChoice) => void; inspect: (card: Card, source?: HTMLElement) => void; help: () => void;
  fighter: Character; matches: PracticeMatch[]; playerName: string;
  sound: boolean; setSound: (value: boolean) => void; reduced: boolean; setReduced: (value: boolean) => void;
};

export default function PortraitHub({ page, navigate, play, playLive, inspect, help, fighter, matches, playerName, sound, setSound, reduced, setReduced }: Props) {
  const account = usePortraitAccount();
  const title = useRef<HTMLHeadingElement>(null);
  const [filter, setFilter] = useState("all");
  const [code, setCode] = useState("");
  const [error, setError] = useState("");
  const [expanded, setExpanded] = useState<number | null>(null);
  const [mode, setMode] = useState<SetupMode | null>(null);
  const [difficulty, setDifficulty] = useState<0 | 1 | 2>(1);
  const wins = matches.filter(match => match.won).length;
  useEffect(() => { title.current?.focus({ preventScroll: true }); }, [page]);
  useEffect(() => { if (page === "join") setCode(new URLSearchParams(window.location.search).get("id") ?? ""); }, [page]);

  const heading = (label: string, subtitle: string) => <header className={s.pageHeading}><p>ACTION ORDER / {page === "home" ? "ARENA" : "PLAYER HUB"}</p><h1 ref={title} tabIndex={-1}>{label}</h1><span>{subtitle}</span></header>;
  const tile = (destination: HubPage, icon: string, label: string, description?: string) => <button className={s.menuTile} onClick={() => navigate(destination)}><HubIcon name={icon} /><span><strong>{label}</strong>{description && <small>{description}</small>}</span><HubIcon name="chevron_right" /></button>;
  const empty = (icon: string, label: string, description: string) => <div className={s.empty}><HubIcon name={icon} /><h2>{label}</h2><p>{description}</p></div>;

  return <div className={`${s.page} ${page === "home" ? s.home : ""} ${page === "market" ? s.market : ""} ${page === "create" ? s.create : ""}`}>
    {page === "home" && <>
      {account.connected && <div className={`${s.balanceHud} ${account.miniPay ? s.stableHud : ""}`} role="group" aria-label="Wallet balances">
        {account.miniPay ? account.stableBalances.filter(coin => coin.key === account.preferredStable.key).map(coin => <button key={coin.key} onClick={() => navigate("profile")} aria-label={`${coin.symbol} ${coin.status}: ${coin.display}. Open account`}><span className={s.goodCoin} style={{ color: coin.color }} aria-hidden="true">$</span><span><small>{coin.symbol}</small><strong>{coin.display}</strong></span><span className={s.walletHint}>YOUR WALLET</span><HubIcon name="chevron_right" /></button>) : <>
        <button onClick={() => navigate("profile")} aria-label={`G$ ${account.gdollarBalanceStatus}: ${account.gdollarBalance}. Open account`}><span className={s.goodCoin} aria-hidden="true">G$</span><span><small>G$</small><strong>{account.gdollarBalance}</strong></span><HubIcon name="chevron_right" /></button>
        <button onClick={() => navigate("profile")} aria-label={`CELO ${account.celoBalanceStatus}: ${account.celoBalance}. Open account`}><span className={s.celoCoin} aria-hidden="true">C</span><span><small>CELO</small><strong>{account.celoBalance}</strong></span><HubIcon name="chevron_right" /></button>
        </>}
      </div>}
      <section className={s.homeHero}>
        <img src="/new-assets/landing-hero.webp" alt="Action Order fighters in the neon city arena" fetchPriority="high" />
        <div className={s.heroCopy}><p>FIVE CARDS. ONE PERFECT ORDER.</p><h1 ref={title} tabIndex={-1}>ENTER THE ARENA</h1><span>Choose your fighter. Build your sequence.<br />Outplay your opponent.</span></div>
      </section>
      <div className={s.homeActions}>
        <button className={`${s.action} ${s.primary}`} onClick={() => navigate("create")}><HubIcon name="add" /><span>CREATE MATCH<small>Start here · Play against the House</small></span><HubIcon name="chevron_right" /></button>
        <div className={s.quickActions}>{tile("join", "group", "JOIN MATCH")}{tile("tournament", "emoji_events", "HOUSE EVENT")}</div>
        <PortraitDailyClaim key={account.address} signIn={() => navigate("profile")} />
        <PortraitAirtimeStreak />
        <div className={s.sectionTitle}><h2>PLAYER HUB</h2><span>YOUR ARENA</span></div>
        <div className={s.quickActions}>{tile("leaderboard", "leaderboard", "LEADERBOARD")}{tile("profile", "person", "PROFILE")}{tile("market", "shopping_bag", "BLACK MARKET")}<SeasonPassTile open={() => navigate("season-pass")} /></div>
        {!account.miniPay && <a href="/support" className={`${s.action} ${s.supportAction}`}><HubIcon name="how_to_vote" /><span>SUPPORT ACTION ORDER<small>Vote with your existing wallet · GoodBuilders S5</small></span><HubIcon name="chevron_right" /></a>}
        <button className={s.news} onClick={help}><img src="/new-assets/fighters-energy-sm.webp" alt="" /><span><small>NEW TO ACTION ORDER?</small><strong>Learn the art of the order</strong><span>Tap. Counter. Build your first order →</span></span></button>
      </div>
    </>}

    {page === "create" && <>
      {heading("CREATE MATCH", "Choose how you want to enter the arena.")}
      <div className={s.modeArt}><img src="/new-assets/gameplay-landing-lite.webp" alt="The fighting arena" /></div>
      <div className={s.stack}>{([["house", "smart_toy", "VS HOUSE", "Take on the House AI. First to three rounds."], ["ranked", "military_tech", "RANKED", "Compete for your place on the leaderboard."], ["private", "group", "PRIVATE MATCH", "Bring a friend. Settle it in the arena."]] as const).map(([id, icon, label, desc]) => <button key={id} className={s.mode} aria-haspopup="dialog" onClick={() => setMode(id)}><HubIcon name={icon} /><span><strong>{label}</strong><small>{desc}</small></span><HubIcon name="chevron_right" /></button>)}</div>
      <button className={s.helpButton} onClick={help}>How to play <HubIcon name="help_outline" /></button>
      {mode && <PortraitMatchSetup key={mode} mode={mode} close={() => setMode(null)} play={play} playLive={playLive} openPass={() => { setMode(null); navigate("season-pass"); }} reduced={reduced} />}
    </>}

    {page === "join" && <>
      {heading("JOIN MATCH", "Enter your rival’s room code or find an open arena.")}
      <form className={s.panel} onSubmit={event => { event.preventDefault(); const room = code.trim(); if (!/^[a-zA-Z0-9_-]{1,160}$/.test(room)) { setError("Enter the room code exactly as your rival shared it."); return; } playLive({ mode: "join", room }); }}><label className={s.field}>ROOM CODE<input autoComplete="off" spellCheck={false} value={code} maxLength={160} onChange={event => setCode(event.target.value)} placeholder="AO-…" required /></label>{error && <p role="alert" className={s.error}>{error}</p>}<button className={`${s.action} ${s.primary}`} disabled={!account.connected || !account.serviceReady}>JOIN ARENA<HubIcon name="login" /></button></form>
      <PortraitOpenRooms join={playLive} />
    </>}

    {page === "profile" && <>
      {heading("PLAYER PROFILE", "Your fighter. Your record. Your collection.")}
      <PortraitAccount />
      {!account.miniPay && <a href="/support" className={`${s.action} ${s.supportAction}`}><HubIcon name="how_to_vote" /><span>SUPPORT ACTION ORDER<small>Your GoodBuilders community vote</small></span><HubIcon name="chevron_right" /></a>}
      <PortraitDailyClaim key={account.address} signIn={() => void account.signIn()} />
      <PortraitAirtimeStreak />
      <section className={`${s.panel} ${s.identity}`}><div className={s.avatar}><img src={fighter.portrait} alt={fighter.name} /></div><div><span className={s.rank}>{account.connected ? "PLAYER" : "GUEST"}</span><h2>{playerName}</h2><p>{fighter.name} · {fighter.className}</p><button onClick={() => navigate("settings")}>EDIT PROFILE <HubIcon name="edit" /></button></div></section>
      <SeasonPassCallout open={() => navigate("season-pass")} />
      <PortraitMatchRecord summary />
      <div className={s.sectionTitle}><h2>PRACTICE SESSION</h2></div>
      <div className={s.stats}><div><strong>{matches.length}</strong><span>MATCHES</span></div><div><strong>{wins}</strong><span>WINS</span></div><div><strong>{matches.length ? `${Math.round(wins / matches.length * 100)}%` : "—"}</strong><span>WIN RATE</span></div></div>
      <p className={s.notice}>Your practice record from this preview session.</p>
      <div className={s.stack}>{tile("rewards", "redeem", "REWARDS", "Daily claim, bounty & House prizes")}{tile("progress", "military_tech", "ARENA PROGRESS", "Daily check-in & saved achievements")}{!account.miniPay && tile("referrals", "group_add", "INVITE FRIENDS", "Share your link and earn points")}</div>
      <div className={s.stack}>{tile("collection", "style", "MY CARDS", "Browse your starting collection")}{tile("history", "history", "MATCH HISTORY", `${matches.length} practice matches`)}{tile("trade", "swap_horiz", "CARD TRADING", "Send and manage real offers")}{tile("settings", "settings", "SETTINGS", "Name, sound and combat effects")}</div>
    </>}

    {(page === "collection" || page === "market") && <>
      {heading(page === "market" ? "BLACK MARKET" : "MY CARDS", page === "market" ? "Acquire rare, devastating cards. Own them permanently and attune them once unlocked." : "Know your cards before you enter the arena.")}
      {page === "market" && <div className={s.marketLabel}>PREMIUM CARDS</div>}
      {page === "market" && <p className={s.notice}>Buy premium cards with {account.miniPay ? "USDT, USDC or USDm" : "G$"}. Tap a card to review its price and payment.</p>}
      {account.ownershipLoading && <p className={s.notice}>Loading your collection…</p>}
      {account.ownershipError && <p role="alert" className={s.error}>Couldn’t load premium cards. <button onClick={() => void account.refresh()}>Retry</button></p>}
      <div className={s.filterBar} role="group" aria-label="Filter catalogue">{["all", "strike", "defense", "control"].map(type => <button key={type} aria-pressed={filter === type} onClick={() => setFilter(type)}>{type}</button>)}</div>
      <div className={s.cardGrid}>{CARDS.filter(card => page === "market" ? card.isPremium : !card.isWild && (!card.isPremium || account.owned.includes(card.id))).filter(card => filter === "all" || card.type === filter).map(card => <button key={card.id} onClick={event => inspect(card, event.currentTarget)} aria-label={`Inspect ${card.name}`}><div className={s.cardImage}><img src={card.image} alt="" loading="lazy" /></div><span style={{ color: card.color }}>{card.type.toUpperCase()} · {card.energyCost} ENERGY</span><strong>{card.name}</strong><small>{page === "market" ? account.owned.includes(card.id) ? "OWNED" : account.miniPay ? `$${((card.price ?? 3000) / 1000 * 0.08).toFixed(2)} ${account.preferredStable.symbol}` : `${(card.price ?? 3000) * 0.08} G$ · ${(card.price ?? 3000) / 1000} CELO` : `${card.knock} Knock · ${card.priority} Priority`}</small></button>)}</div>
      <button className={s.action} onClick={() => navigate(page === "market" ? "collection" : "market")}>{page === "market" ? "VIEW MY CARDS" : "EXPLORE BLACK MARKET"}<HubIcon name="arrow_forward" /></button>
    </>}

    {page === "history" && <>
      {heading("MATCH HISTORY", "Every fight has a story.")}
      <PortraitMatchRecord />
      <div className={s.sectionTitle}><h2>PRACTICE SESSION</h2></div>
      {matches.length === 0 ? <>{empty("history", "YOUR FIRST FIGHT AWAITS", "Completed practice matches will appear here with their round-by-round results.")}<button className={`${s.action} ${s.primary}`} onClick={play}>ENTER THE ARENA<HubIcon name="arrow_forward" /></button></> : [...matches].reverse().map(match => <div className={s.panel} key={match.id}><button className={s.historyRow} onClick={() => setExpanded(expanded === match.id ? null : match.id)} aria-expanded={expanded === match.id}><img src={match.fighter.portrait} alt="" /><span><strong style={{ color: match.won ? "#4ade80" : "#f87171" }}>{match.won ? "VICTORY" : "DEFEAT"}</strong><small>{match.fighter.name} vs {match.opponent.name}</small></span><b>{match.rounds.filter(round => round.roundWinner === "player").length} – {match.rounds.filter(round => round.roundWinner === "opponent").length}</b><HubIcon name={expanded === match.id ? "expand_less" : "expand_more"} /></button>{expanded === match.id && match.rounds.map((round, i) => <div className={s.historyRound} key={i}><strong>ROUND {i + 1}</strong><span>{round.totalPlayerKnock} : {round.totalOpponentKnock} knock</span><p>{round.slots.map(slot => slot.playerCard.name).join(" → ")}</p></div>)}</div>)}
    </>}

    {page === "leaderboard" && <>
      {heading("LEADERBOARD", "The arena remembers its best.")}
      <PortraitLeaderboard />
    </>}

    {page === "settings" && <>
      {heading("SETTINGS", "Make the arena yours.")}
      <PortraitNameForm />
      <div className={s.panel}><label className={s.setting}><span><strong>GAME SOUND</strong><small>Music, announcer, taps and card clashes.</small></span><input type="checkbox" data-sound-toggle checked={sound} onChange={event => setSound(event.target.checked)} /></label><label className={s.setting}><span><strong>REDUCED EFFECTS</strong><small>Reduce menu and combat animations.</small></span><input type="checkbox" checked={reduced} onChange={event => setReduced(event.target.checked)} /></label></div>
      <button className={s.action} onClick={help}>HOW TO PLAY<HubIcon name="help_outline" /></button>
    </>}

    {page === "tournament" && <>
      {heading("HOUSE EVENT", "The Upper Chamber")}
      <div className={s.eventArt}><img src="/new-assets/fighters-energy-sm.webp" alt="Fighters entering the House event" /><strong>FIVE FIGHTS.<br />ONE CHAMPION.</strong></div>
      <div className={s.eventSteps}>{[1, 2, 3, 4, 5].map(number => <div key={number}><HubIcon name={number === 5 ? "emoji_events" : "sports_martial_arts"} /><span>FIGHT {number}</span></div>)}</div>
      <div className={s.panel}><h2>BEAT THE HOUSE</h2><p>Build a five-fight streak against the House AI. Adapt your sequence, counter its cards, and reach the final fight.</p><p className={s.notice}>Hard requires a premium card. Complete five opponents; each match is first to three. The last two fights escalate to Boss AI. A clean Hard run earns 5,000 points; a completed run with rematches earns 2,000.</p><p className={s.notice}>{houseBossBountyLive() && !account.miniPay ? `NEW: ${formatBountyGdollar(HOUSE_BOSS_BOUNTY_POOL_GDOLLAR)} bounty. Each approved clean Hard run takes a ${formatBountyGdollar(HOUSE_BOSS_BOUNTY_PER_WINNER_GDOLLAR)} share — ${HOUSE_BOSS_BOUNTY_WINNERS} shares, first come first served. Claim in Rewards once your win is confirmed.` : houseBossCashPaused() ? "Cash prizes are paused. Earlier earned prizes remain claimable in Rewards." : "Eligible clean Hard runs are reviewed before a prize becomes claimable."}</p></div>
      <div className={s.filterBar} aria-label="Event difficulty">{([0, 1, 2] as const).map(value => <button key={value} aria-pressed={difficulty === value} disabled={value === 2 && !account.owned.length} onClick={() => setDifficulty(value)}>{["EASY", "MODERATE", "HARD"][value]}</button>)}</div>
      <SeasonPassCallout open={() => navigate("season-pass")} />
      <button className={`${s.action} ${s.primary}`} disabled={!account.connected || !account.serviceReady} onClick={() => playLive({ mode: "house", difficulty, event: true })}>ENTER THE UPPER CHAMBER<HubIcon name="arrow_forward" /></button>
      <button className={s.action} onClick={() => navigate("rewards")}>VIEW HOUSE REWARDS</button>
    </>}

    {page === "trade" && <>
      {heading("CARD TRADING", "Find the missing piece of your strategy.")}
      <PortraitTrading key={account.address} />
    </>}

    {page === "rewards" && <>{heading("REWARDS", "Earn it in the arena. Claim it here.")}<PortraitRewards key={account.address} /></>}
    {page === "progress" && <>{heading("ARENA PROGRESS", "Make every fight count.")}<PortraitPlayerProgress key={account.address} /></>}
    {page === "referrals" && <>{heading("INVITE FRIENDS", "Every rival starts with an invitation.")}<PortraitReferrals key={account.address} /></>}

    {page === "season-pass" && <>
      {heading("SEASON PASS", "Your ticket to the arena.")}
      <PortraitSeasonPass play={play} enter={() => navigate("create")} />
    </>}
  </div>;
}
