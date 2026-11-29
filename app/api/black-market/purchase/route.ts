import { cardCeloAmount as ptsToCelo, cardStableAmount as ptsToStable, cardGdollarAmount as ptsToGdollar } from "../../../lib/cardPurchase";
import { fulfillPayment } from "../../../lib/paymentLedger";
import { NextRequest, NextResponse } from "next/server";
import { createPublicClient, decodeFunctionData, http, parseAbiItem } from "viem";
import { celo } from "viem/chains";
import { CARDS } from "../../../lib/gameData";
import { recordBlackMarketPurchaseActivity } from "../../../lib/opsActivity";
import { sanitizePlayerName } from "../../../lib/rateLimit";
import { isRedisConfigured, redis } from "../../../lib/redis";
import {
  TREASURY_ADDRESS,
  TREASURY_MINIPAY_ADDRESS,
  USDT_CONTRACT,
  USDC_CONTRACT,
  CUSD_CONTRACT,
  treasurySelfPurchaseViolation,
  type PurchaseCurrency,
} from "../../../lib/cusd";
import { GDOLLAR_CONTRACT } from "../../../lib/gooddollar";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const publicClient = createPublicClient({ chain: celo, transport: http("https://forno.celo.org") });
const transferEvent = parseAbiItem("event Transfer(address indexed from, address indexed to, uint256 value)");
// The client pays with a direct ERC-20 transfer(), so the calldata is a
// log-independent record of the same payment.
const transferFn = parseAbiItem("function transfer(address to, uint256 amount) returns (bool)");

// Server-authoritative record of premium cards a wallet has paid for.
function ownedPremiumKey(address: string) {
  return `owned-premium:${address.toLowerCase()}`;
}

const STABLE_TOKENS = {
  usdt: { address: USDT_CONTRACT, decimals: 6 },
  usdc: { address: USDC_CONTRACT, decimals: 6 },
  cusd: { address: CUSD_CONTRACT, decimals: 18 },
} as const;

/**
 * GET /api/black-market/purchase?address=0x…  →  { owned: string[] }
 *
 * Ownership is recorded server-side on a verified purchase, but nothing ever
 * served it back — the client kept its own list in localStorage. So when
 * gameStore cleared local progress (a different wallet signing in on the same
 * device, cleared storage, a new browser), paid-for cards vanished with no way
 * to restore them, even though the record here was intact the whole time.
 */
export async function GET(req: NextRequest) {
  if (req.nextUrl.searchParams.get("checkout") === "1") {
    if (!isRedisConfigured) return NextResponse.json({ error: "Purchases are unavailable in this local environment." }, { status: 503 });
    try {
      await redis.get("market:health");
      return NextResponse.json({ ready: true }, { headers: { "Cache-Control": "no-store" } });
    } catch {
      return NextResponse.json({ error: "The market is temporarily unavailable. Please try again." }, { status: 503 });
    }
  }
  const address = req.nextUrl.searchParams.get("address")?.toLowerCase();
  if (!address || !/^0x[0-9a-f]{40}$/.test(address)) {
    return NextResponse.json({ error: "Invalid address" }, { status: 400 });
  }
  const owned = await redis.smembers(ownedPremiumKey(address)).catch(() => [] as string[]);
  // Filter against the catalog so a renamed or retired card cannot leave a
  // dangling id in the player's deck.
  const valid = (owned ?? []).filter((id) => CARDS.some((c) => c.id === id && c.isPremium));
  return NextResponse.json({ address, owned: valid });
}

export async function POST(req: NextRequest) {
  if (!isRedisConfigured) return NextResponse.json({ error: "Purchases are unavailable in this local environment." }, { status: 503 });
  let body: {
    address?: string;
    playerName?: string | null;
    cardId?: string;
    currency?: PurchaseCurrency;
    pricePoints?: number;
    txHash?: string;
  };

  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const address = body.address?.toLowerCase();
  if (!address || !/^0x[0-9a-f]{40}$/.test(address)) {
    return NextResponse.json({ error: "Invalid address" }, { status: 400 });
  }
  const buyer = address as `0x${string}`;
  if (!body.cardId) {
    return NextResponse.json({ error: "cardId required" }, { status: 400 });
  }
  const card = CARDS.find((item) => item.id === body.cardId);
  if (!card || !card.isPremium) {
    return NextResponse.json({ error: "Unknown card" }, { status: 400 });
  }
  const currency = body.currency;
  if (currency !== "celo" && currency !== "gdollar" && currency !== "usdt" && currency !== "usdc" && currency !== "cusd") {
    return NextResponse.json({ error: "Invalid currency" }, { status: 400 });
  }
  if (treasurySelfPurchaseViolation(buyer, currency)) {
    return NextResponse.json({ error: "Payment wallet cannot be the treasury wallet" }, { status: 403 });
  }
  const normalizedTxHash = body.txHash?.trim().toLowerCase();
  if (!normalizedTxHash || !/^0x[0-9a-f]{64}$/.test(normalizedTxHash)) {
    return NextResponse.json({ error: "Valid txHash required" }, { status: 400 });
  }
  const txHash = normalizedTxHash as `0x${string}`;

  // Price is the card's authoritative price, never the caller-supplied value.
  const pricePoints = card.price ?? 3000;

  // ── Verify the on-chain payment ───────────────────────────────────────────
  const verified = await verifyPayment(currency, txHash, buyer, pricePoints).catch(() => false);
  if (!verified) {
    return NextResponse.json({ error: "Payment not verified", pending: true }, { status: 402 });
  }

  // ── Grant ownership (authoritative) + record telemetry ────────────────────
  const result = await fulfillPayment({ kind: "card", address: buyer, item: card.id, txHash });
  if (result === "used") return NextResponse.json({ error: "Transaction already used for another purchase" }, { status: 409 });
  if (result === "already") return NextResponse.json({ ok: true });
  await recordBlackMarketPurchaseActivity({
    address,
    playerName: sanitizePlayerName(body.playerName),
    cardId: card.id,
    cardName: card.name,
    currency,
    pricePoints,
    txHash,
    purchasedAt: Date.now(),
  });

  return NextResponse.json({ ok: true });
}

async function verifyPayment(
  currency: PurchaseCurrency,
  txHash: `0x${string}`,
  buyer: `0x${string}`,
  pricePoints: number,
): Promise<boolean> {
  // The client POSTs right after submitting, so the tx may not be mined yet —
  // wait briefly for the receipt (Celo blocks are ~1s).
  const receipt = await publicClient
    .waitForTransactionReceipt({ hash: txHash, timeout: 8000, confirmations: 1 })
    .catch(() => null);
  if (!receipt || receipt.status !== "success") return false;

  // Native CELO — direct value transfer from buyer to treasury.
  if (currency === "celo") {
    const tx = await publicClient.getTransaction({ hash: txHash }).catch(() => null);
    if (!tx) return false;
    return (
      tx.from?.toLowerCase() === buyer.toLowerCase() &&
      tx.to?.toLowerCase() === TREASURY_ADDRESS.toLowerCase() &&
      tx.value >= ptsToCelo(pricePoints)
    );
  }

  // ERC-20 transfer from buyer to the matching treasury, >= price.
  const isGdollar = currency === "gdollar";
  const token = isGdollar ? GDOLLAR_CONTRACT : STABLE_TOKENS[currency].address;
  const treasury = isGdollar ? TREASURY_ADDRESS : TREASURY_MINIPAY_ADDRESS;
  const minAmount = isGdollar
    ? ptsToGdollar(pricePoints)
    : ptsToStable(pricePoints, STABLE_TOKENS[currency].decimals);

  const logs = await publicClient.getLogs({
    address: token,
    event: transferEvent,
    args: { from: buyer, to: treasury },
    fromBlock: receipt.blockNumber,
    toBlock: receipt.blockNumber,
  }).catch(() => null);

  if (logs?.some(
    (l) =>
      l.transactionHash?.toLowerCase() === txHash.toLowerCase() &&
      BigInt((l.args as { value?: bigint }).value ?? 0n) >= minAmount,
  )) {
    return true;
  }

  // No log is NOT proof of no payment. The query can fail outright, and Celo
  // RPCs (Forno especially) return an empty array for a valid query without
  // erroring — so concluding "unpaid" here takes the buyer's money and withholds
  // the card. This is the same failure that cost season-pass buyers their G$.
  //
  // The transaction's own calldata settles it: a success receipt plus a
  // transfer() to the treasury for at least the price, sent by the crediting
  // wallet, is the payment. No log query involved.
  const tx = await publicClient.getTransaction({ hash: txHash }).catch(() => null);
  if (!tx?.input) return false;
  if (tx.from?.toLowerCase() !== buyer.toLowerCase()) return false;
  if (tx.to?.toLowerCase() !== token.toLowerCase()) return false;
  try {
    const decoded = decodeFunctionData({ abi: [transferFn], data: tx.input });
    if (decoded.functionName !== "transfer") return false;
    const [to, amount] = decoded.args as readonly [`0x${string}`, bigint];
    return to.toLowerCase() === treasury.toLowerCase() && amount >= minAmount;
  } catch {
    return false;
  }
}
