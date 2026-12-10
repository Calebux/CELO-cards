// Server only. GoodCash: players cash G$ out to a Nigerian bank account.
//
// Non-custodial, the way Jara does it: the player's own wallet signs ONE
// transaction to GoodCash's router; GoodCash swaps and pays the bank. We never
// hold the money or a key. We only record what GoodCash's server tells us, from
// signed webhooks, never from browser events (anyone can fake those).
//
// Keys:
//   NEXT_PUBLIC_GOODCASH_KEY   publishable (gc_pk_...), the only one the browser sees
//   GOODCASH_SECRET_KEY        secret (gc_sk_...), server only: registering the webhook
//   GOODCASH_WEBHOOK_SECRET    whsec_..., returned when the webhook URL is registered
//
// Register the webhook once per key:
//   curl -X PUT https://api.goodcash.xyz/v1/webhooks -H "Authorization: Bearer $GOODCASH_SECRET_KEY" \
//     -H "Content-Type: application/json" -d '{"url":"https://www.actionorder.xyz/api/goodcash/webhook"}'

import { verifyWebhook } from "@goodcash/sdk/server";
import { createPublicClient, createWalletClient, encodeFunctionData, http, parseAbi, type Address } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { celo } from "viem/chains";
import { redis } from "./redis";

type EventData = {
  id?: string;
  partnerRef?: string | null;
  wallet?: string;
  amountG?: string | number;
  receive?: { naira?: number };
};
type Event = { id: string; type: string; mode?: string; data: EventData };

export type CashOutRecord = {
  eventId: string;
  cashOutId: string | null;
  type: string;
  status: "paid" | "failed" | "refunded";
  wallet: string;
  amountG: number | null;
  naira: number | null;
  mode: string | null;
  at: number;
};

export type WebhookOutcome = { status: number; body: Record<string, unknown> };

const YEAR_S = 365 * 24 * 60 * 60;
const ADDR = /^0x[0-9a-f]{40}$/;
const eventKey = (id: string) => `goodcash:event:${id}`;
const walletKey = (wallet: string) => `goodcash:cashouts:${wallet}`;

function statusOf(type: string): CashOutRecord["status"] | null {
  if (type === "cashout.paid") return "paid";
  if (type === "cashout.failed" || type === "cashout.expired") return "failed";
  if (type === "cashout.refunded") return "refunded";
  return null; // cashout.delayed, cashout.test, ...: acknowledged, nothing recorded
}

/**
 * Check the signature on the RAW body, then record each event once. A 5xx makes
 * GoodCash retry later; the same event arriving twice is ignored.
 */
export async function handleGoodCashWebhook(raw: string, signature: string | null): Promise<WebhookOutcome> {
  const secret = process.env.GOODCASH_WEBHOOK_SECRET?.trim();
  if (!secret) return { status: 503, body: { error: "Webhook not configured" } };

  let event: Event;
  try {
    event = (await verifyWebhook<EventData>(raw, signature, secret)) as unknown as Event;
  } catch {
    return { status: 400, body: { error: "Bad signature" } };
  }

  const status = statusOf(event.type);
  if (!status) return { status: 200, body: { ok: true, ignored: event.type } };

  // We send the player's wallet as partnerRef, but that came from the browser.
  // The wallet GoodCash itself saw sign is the one that counts.
  const wallet = typeof event.data.wallet === "string" ? event.data.wallet.toLowerCase() : "";
  if (!ADDR.test(wallet)) return { status: 200, body: { ok: true, ignored: "no-wallet" } };

  const amountG = event.data.amountG != null && Number.isFinite(Number(event.data.amountG)) ? Number(event.data.amountG) : null;
  const record: CashOutRecord = {
    eventId: event.id,
    cashOutId: event.data.id ?? null,
    type: event.type,
    status,
    wallet,
    amountG,
    naira: event.data.receive?.naira ?? null,
    mode: event.mode ?? null,
    at: Date.now(),
  };

  try {
    const first = await redis.set(eventKey(event.id), record, { nx: true, ex: YEAR_S });
    if (first === null) return { status: 200, body: { ok: true, duplicate: true } };
    await redis.zadd(walletKey(wallet), {}, { score: record.at, member: event.id });
    // Live totals only: test events must never inflate the real numbers.
    if (status === "paid" && record.mode !== "test") {
      await redis.incr("goodcash:paid:count");
      // Whole units: good enough for a running total, and the records keep the exact figures.
      if (amountG) await redis.incrby("goodcash:paid:g", Math.round(amountG));
      if (record.naira) await redis.incrby("goodcash:paid:naira", Math.round(record.naira));
    }
    return { status: 200, body: { ok: true } };
  } catch {
    // Undo the claim so GoodCash's retry can record it.
    await redis.del(eventKey(event.id)).catch(() => {});
    return { status: 500, body: { error: "Not recorded yet" } };
  }
}

/** A wallet's cash-outs, newest first. */
export async function cashOutsFor(wallet: string, limit = 20): Promise<CashOutRecord[]> {
  const ids = await redis.zrange<string>(walletKey(wallet.toLowerCase()), 0, limit - 1, { rev: true });
  const rows = await Promise.all(ids.map((id) => redis.get<CashOutRecord>(eventKey(id)).catch(() => null)));
  return rows.filter((r): r is CashOutRecord => !!r);
}

// ── Network fee: GoodDollar's free gas faucet ─────────────────────────────────
// A player holding only G$ can't pay the CELO fee to cash out. GoodDollar's
// faucet tops up verified wallets for free (at most about once a day, its own
// rule); the treasury only pays the tiny gas to ask it. Same as Jara.

const FAUCET = "0x4F93Fa058b03953C851eFaA2e4FC5C34afDFAb84" as const;
const FAUCET_ABI = parseAbi(["function canTop(address _user) view returns (bool)", "function topWallet(address _user)"]);
/** A G$ transferAndCall costs roughly this; with headroom. */
const CASHOUT_GAS = 400_000n;

/**
 * Make sure this wallet has enough CELO to send the cash-out. true = enough now.
 * Never throws on the faucet path: if it fails, the wallet decides.
 */
export async function ensureCashOutGas(address: Address): Promise<boolean> {
  const pc = createPublicClient({ chain: celo, transport: http(process.env.CELO_RPC_URL ?? "https://forno.celo.org") });
  const needed = CASHOUT_GAS * (await pc.getGasPrice()) * 2n;
  if ((await pc.getBalance({ address })) >= needed) return true;

  const key = process.env.TREASURY_PRIVATE_KEY;
  if (!key) return false;
  const canTop = await pc.readContract({ address: FAUCET, abi: FAUCET_ABI, functionName: "canTop", args: [address] }).catch(() => false);
  if (!canTop) return false;

  // One faucet request per wallet per day from us, whatever the faucet allows.
  const day = new Date().toISOString().slice(0, 10);
  const mine = await redis.set(`goodcash:faucet:${address.toLowerCase()}:${day}`, 1, { nx: true, ex: 2 * 24 * 60 * 60 });
  if (mine === null) return (await pc.getBalance({ address })) >= needed;

  const account = privateKeyToAccount((key.startsWith("0x") ? key : `0x${key}`) as `0x${string}`);
  const wallet = createWalletClient({ account, chain: celo, transport: http(process.env.CELO_RPC_URL ?? "https://forno.celo.org") });
  const hash = await wallet.sendTransaction({
    to: FAUCET,
    data: encodeFunctionData({ abi: FAUCET_ABI, functionName: "topWallet", args: [address] }),
  });
  await pc.waitForTransactionReceipt({ hash, timeout: 30_000 }).catch(() => null);
  return (await pc.getBalance({ address })) >= needed;
}
