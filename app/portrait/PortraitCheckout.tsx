"use client";

import { useEffect, useRef, useState } from "react";
import { getAccount } from "wagmi/actions";
import { useConfig, useSendTransaction, useSwitchChain, useWriteContract } from "wagmi";
import { celo } from "wagmi/chains";
import { cardCeloAmount, cardGdollarAmount, cardStableAmount, registerPremiumPurchase, type CardPurchase } from "../lib/cardPurchase";
import { GDOLLAR_ABI, GDOLLAR_CONTRACT } from "../lib/gooddollar";
import { TREASURY_ADDRESS, TREASURY_MINIPAY_ADDRESS, ERC20_ABI } from "../lib/cusd";
import { getMiniPayWriteOverrides } from "../lib/minipay";
import { getStablecoin, isMiniPayStableKey } from "../lib/stablecoins";
import { getPremiumPaymentOptions, PREMIUM_PAYMENT_META, type PremiumPaymentCurrency } from "../lib/premiumPayments";
import { friendlyTxError, isUserRejectedTx } from "../lib/txErrors";
import { useGameStore } from "../lib/gameStore";
import type { Card } from "../lib/gameData";
import { PortraitSignIn } from "./PortraitAccount";
import { usePortraitAccount } from "./usePortraitAccount";
import s from "./hub.module.css";

const pendingKey = (address: string, cardId: string) => `ao-pending-card:${address.toLowerCase()}:${cardId}`;
// Survives closing/reopening the card while the wallet prompt is still open.
const activePurchases = new Set<string>();

export default function PortraitCheckout({ card }: { card: Card }) {
  const account = usePortraitAccount();
  const config = useConfig();
  const { switchChainAsync } = useSwitchChain();
  const { writeContractAsync } = useWriteContract();
  const { sendTransactionAsync } = useSendTransaction();
  const [currency, setCurrency] = useState<PremiumPaymentCurrency>(account.miniPay ? account.preferredStable.key : "gdollar");
  const manualCurrency = useRef(false);
  const [busy, setBusy] = useState(false);
  const [phase, setPhase] = useState("");
  const [error, setError] = useState("");
  const [pending, setPending] = useState<CardPurchase | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [complete, setComplete] = useState(false);
  const inFlight = useRef(false);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const price = card.price ?? 3000;
  const owned = account.owned.includes(card.id) || complete;
  const currencies = getPremiumPaymentOptions(account.miniPay, account.preferredStable.key);
  const currencyLabel = PREMIUM_PAYMENT_META[currency].label;
  useEffect(() => {
    if (account.miniPay && !manualCurrency.current && !pending && !busy) setCurrency(account.preferredStable.key);
  }, [account.miniPay, account.preferredStable.key, pending, busy]);

  useEffect(() => {
    setPending(null); setComplete(false); setError(""); setLoaded(false);
    if (account.address) {
      try {
        const raw = localStorage.getItem(pendingKey(account.address, card.id));
        if (raw) {
          const saved = JSON.parse(raw) as CardPurchase;
          if (saved.address.toLowerCase() !== account.address.toLowerCase() || saved.cardId !== card.id || !/^0x[0-9a-f]{64}$/i.test(saved.txHash) || !["gdollar", "celo", "usdt", "usdc", "cusd"].includes(saved.currency)) throw new Error("Invalid saved payment");
          if (account.miniPay !== isMiniPayStableKey(saved.currency)) throw new Error("Reopen the wallet environment where you submitted this payment.");
          setPending(saved); setCurrency(saved.currency); manualCurrency.current = true;
        }
      } catch { setError("Saved payment details could not be read. Check your wallet activity before purchasing."); return; }
    }
    setLoaded(true);
  }, [account.address, card.id]);

  const buy = async () => {
    const address = account.address;
    if (!address || inFlight.current || owned || !loaded) return;
    const key = pendingKey(address, card.id);
    if (activePurchases.has(key)) { setError("This purchase is already processing. Check your wallet, then reopen the card."); return; }
    activePurchases.add(key);
    inFlight.current = true; setBusy(true); setError("");
    const sameAccount = () => getAccount(config).address?.toLowerCase() === address.toLowerCase();
    let purchase = pending;
    try {
      // Another mounted checkout may have submitted while this one opened.
      const saved = localStorage.getItem(key);
      if (!purchase && saved) {
        const receipt = JSON.parse(saved) as CardPurchase;
        if (receipt.address.toLowerCase() !== address.toLowerCase() || receipt.cardId !== card.id || !/^0x[0-9a-f]{64}$/i.test(receipt.txHash)) throw new Error("Saved payment details could not be read. Check your wallet activity.");
        purchase = receipt;
        setPending(receipt);
      }
      if (!purchase) {
        setPhase("CHECKING CHECKOUT…");
        const preflight = await fetch("/api/black-market/purchase?checkout=1", { cache: "no-store" });
        const readiness = await preflight.json();
        if (!preflight.ok || !readiness.ready) throw new Error(readiness.error ?? "The market is unavailable. Please retry.");
        // Refuse to open the wallet if this browser cannot keep the receipt.
        localStorage.setItem(`${key}:check`, "1"); localStorage.removeItem(`${key}:check`);
        if (!sameAccount()) throw new Error("Your account changed. Reopen this card to continue.");
        if (getAccount(config).chainId !== celo.id) {
          if (account.miniPay) throw new Error("Reopen this game from your MiniPay wallet and try again.");
          setPhase("SWITCH TO CELO…");
          await switchChainAsync({ chainId: celo.id });
        }
        if (!sameAccount() || getAccount(config).chainId !== celo.id) throw new Error("Connect the selected wallet on Celo and retry.");
        setPhase("CONFIRM IN YOUR WALLET…");
        if (account.miniPay !== isMiniPayStableKey(currency)) throw new Error("Choose a supported payment currency.");
        const coin = isMiniPayStableKey(currency) ? getStablecoin(currency) : null;
        const txHash = coin
          ? await writeContractAsync({ address: coin.address, abi: ERC20_ABI, functionName: "transfer", args: [TREASURY_MINIPAY_ADDRESS, cardStableAmount(price, coin.decimals)], account: address, chainId: celo.id, ...getMiniPayWriteOverrides() })
          : currency === "gdollar"
          ? await writeContractAsync({ address: GDOLLAR_CONTRACT, abi: GDOLLAR_ABI, functionName: "transfer", args: [TREASURY_ADDRESS, cardGdollarAmount(price)], account: address, chainId: celo.id })
          : await sendTransactionAsync({ to: TREASURY_ADDRESS, value: cardCeloAmount(price), account: address, chainId: celo.id });
        purchase = { address, cardId: card.id, currency, pricePoints: price, txHash, playerName: account.playerName || null };
        // Preserve the hash before server verification. Retrying only verifies
        // this transaction; it never asks the wallet to transfer a second time.
        if (mounted.current && sameAccount()) setPending(purchase);
        localStorage.setItem(key, JSON.stringify(purchase));
      }
      setPhase("VERIFYING PAYMENT…");
      await registerPremiumPurchase(purchase);
      localStorage.removeItem(key);
      if (sameAccount()) {
        useGameStore.getState().purchaseCard(card.id, 0);
        if (mounted.current) { setComplete(true); setPending(null); }
        void account.refresh();
      }
    } catch (e) {
      if (mounted.current && sameAccount()) setError(purchase
        ? `Payment submitted. ${e instanceof Error ? e.message : "Confirmation is still pending."} Retry confirmation below; no new payment will be sent.`
        : isUserRejectedTx(e) ? "Payment cancelled. No purchase was submitted." : friendlyTxError(e, "Couldn't complete checkout. Please retry."));
    } finally {
      activePurchases.delete(key);
      inFlight.current = false;
      if (mounted.current) { setBusy(false); setPhase(""); }
    }
  };

  if (!account.connected) return <div className={s.checkout}>{!account.miniPay && <p className={s.notice}>Sign in to buy this card with G$ or CELO.</p>}<PortraitSignIn /></div>;
  if (owned) return <div className={s.checkout}><p className={s.success} role="status">{complete ? "PURCHASE CONFIRMED" : "IN YOUR COLLECTION"}</p><p className={s.notice}>This card is available in your collection and practice loadout.</p></div>;
  return <div className={s.checkout} aria-label="Card checkout" aria-busy={busy}>
    <div className={s.filterBar} role="group" aria-label="Payment currency">{currencies.map(option => <button key={option.key} disabled={busy || !!pending} aria-pressed={currency === option.key} onClick={() => { manualCurrency.current = true; setCurrency(option.key); setError(""); }}>{option.label}</button>)}</div>
    <div className={s.checkoutPrice}><span>CARD PRICE</span><strong>{isMiniPayStableKey(currency) ? `${(price / 1000 * 0.08).toFixed(2)} ${currencyLabel}` : currency === "gdollar" ? `${price * 0.08} G$` : `${price / 1000} CELO`}</strong></div>
    <p className={s.notice}>Celo network · Network fees apply. Review the transfer in your wallet before confirming.</p>
    {pending && <p className={s.notice}>Payment receipt saved. <a href={`https://celoscan.io/tx/${pending.txHash}`} target="_blank" rel="noreferrer">View transaction ↗</a></p>}
    {!account.serviceReady && <p role="status" className={s.notice}>{account.serviceError || "Checking checkout availability…"}</p>}
    {account.ownershipError && <p role="alert" className={s.error}>Couldn't load your collection. Refresh your account before buying.</p>}
    {error && <p role="alert" className={s.error}>{error}</p>}
    <button className={`${s.action} ${s.primary}`} disabled={busy || !loaded || (!pending && (!account.serviceReady || account.ownershipLoading || account.ownershipError))} onClick={() => void buy()}>{busy ? phase : pending ? "RETRY CONFIRMATION" : `BUY WITH ${currencyLabel}`}</button>
    {!busy && (!account.serviceReady || account.ownershipError) && <button className={s.helpButton} onClick={() => void account.refresh()}>Refresh account</button>}
  </div>;
}
