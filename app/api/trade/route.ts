import { requirePlayerSession } from "../../lib/playerAuth";
import { NextRequest, NextResponse } from "next/server";
import { redis } from "../../lib/redis";
import { createTradeOffer, applyTradeAction, getInbox, getOutbox } from "../../lib/cardTrade";
import { checkRateLimit } from "../../lib/rateLimit";
import { CARDS } from "../../lib/gameData";

export const dynamic = "force-dynamic";

function ownedPremiumKey(address: string) {
  return `owned-premium:${address.toLowerCase()}`;
}

function isPremiumCardId(cardId: string | null | undefined): cardId is string {
  return !!cardId && CARDS.some((card) => card.id === cardId && card.isPremium);
}

// GET /api/trade?address=0x...&view=inbox|outbox|grants
export async function GET(req: NextRequest) {
  const address = req.nextUrl.searchParams.get("address")?.toLowerCase();
  if (!address || !/^0x[0-9a-f]{40}$/.test(address)) {
    return NextResponse.json({ error: "Invalid address" }, { status: 400 });
  }

  const view = req.nextUrl.searchParams.get("view") ?? "inbox";

  if (view === "grants") {
    // Read-only snapshot: old queue/backfill reads could move a card again
    // after it had already been traded onward to a third player.
    const owned = await redis.smembers(ownedPremiumKey(address));
    return NextResponse.json({ owned });
  }

  const offers = view === "outbox" ? await getOutbox(address) : await getInbox(address);

  // Resolve usernames for counterparties so the client can show names
  // instead of wallet addresses (MiniPay: never display addresses).
  const counterparties = [...new Set(offers.map(o => (view === "outbox" ? o.toAddress : o.fromAddress).toLowerCase()))];
  const names: Record<string, string> = {};
  if (counterparties.length > 0) {
    const values = await redis.mget<string>(...counterparties.map(a => `user:addr:${a}`));
    counterparties.forEach((a, i) => {
      if (values[i]) names[a] = values[i];
    });
  }
  return NextResponse.json({ offers, names });
}

// POST /api/trade — create a new trade offer
// Body: { fromAddress, toUsername, offeredCardId, requestedCardId? }
// (toAddress is still accepted for backwards compatibility, but the client
// sends usernames only — MiniPay apps must not request wallet addresses.)
export async function POST(req: NextRequest) {
  let body: { fromAddress?: string; toAddress?: string; toUsername?: string; offeredCardId?: string; requestedCardId?: string | null };
  try { body = await req.json() as typeof body; } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const fromAddress = body.fromAddress?.toLowerCase();
  let toAddress = body.toAddress?.toLowerCase();
  const toUsername = body.toUsername?.trim();
  const { offeredCardId, requestedCardId = null } = body;

  if (!fromAddress || !/^0x[0-9a-f]{40}$/.test(fromAddress)) {
    return NextResponse.json({ error: "Invalid sender address" }, { status: 400 });
  }
  if (toUsername) {
    if (!/^[a-zA-Z0-9_]{2,20}$/.test(toUsername)) {
      return NextResponse.json({ error: "Invalid username" }, { status: 400 });
    }
    const resolved = await redis.get<string>(`user:name:${toUsername.toLowerCase()}`);
    if (!resolved) {
      return NextResponse.json({ error: "No player found with that username. Ask them to set a username in their Profile." }, { status: 404 });
    }
    toAddress = resolved.toLowerCase();
  }
  if (!toAddress || !/^0x[0-9a-f]{40}$/.test(toAddress)) {
    return NextResponse.json({ error: "Recipient username is required" }, { status: 400 });
  }
  if (!offeredCardId || typeof offeredCardId !== "string") {
    return NextResponse.json({ error: "offeredCardId is required" }, { status: 400 });
  }
  if (!isPremiumCardId(offeredCardId)) {
    return NextResponse.json({ error: "Unknown card" }, { status: 400 });
  }
  if (requestedCardId && !isPremiumCardId(requestedCardId)) {
    return NextResponse.json({ error: "Unknown requested card" }, { status: 400 });
  }
  if (fromAddress === toAddress) {
    return NextResponse.json({ error: "Cannot trade with yourself" }, { status: 400 });
  }

  const authenticated = await requirePlayerSession(req, fromAddress);
  if (typeof authenticated !== "string") return authenticated;

  const allowed = await checkRateLimit(`ratelimit:trade:${fromAddress}`, 10, 60);
  if (!allowed) {
    return NextResponse.json({ error: "Too many requests. Please wait before trying again." }, { status: 429 });
  }

  const owned = await redis.smembers(ownedPremiumKey(fromAddress));
  if (!owned.includes(offeredCardId)) {
    return NextResponse.json({ error: "You no longer own that card." }, { status: 409 });
  }

  const offer = await createTradeOffer(fromAddress, toAddress, offeredCardId, requestedCardId ?? null);
  return NextResponse.json({ ok: true, offer });
}

// PATCH /api/trade — accept, decline, or cancel an offer
// Body: { tradeId, action: 'accept'|'decline'|'cancel', address }
export async function PATCH(req: NextRequest) {
  let body: { tradeId?: string; action?: string; address?: string };
  try { body = await req.json() as typeof body; } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const { tradeId, action, address } = body;
  if (!tradeId || !action || !address) {
    return NextResponse.json({ error: "tradeId, action, and address are required" }, { status: 400 });
  }

  const addr = address.toLowerCase();
  if (!/^0x[0-9a-f]{40}$/.test(addr)) {
    return NextResponse.json({ error: "Invalid address" }, { status: 400 });
  }

  const authenticated = await requirePlayerSession(req, addr);
  if (typeof authenticated !== "string") return authenticated;

  const allowed = await checkRateLimit(`ratelimit:trade-action:${addr}`, 20, 60);
  if (!allowed) {
    return NextResponse.json({ error: "Too many requests. Please wait before trying again." }, { status: 429 });
  }

  const result = await applyTradeAction(tradeId, addr, action);
  if (result === "ok") return NextResponse.json({ ok: true });
  const errors: Record<string, string> = {
    missing: "Trade offer not found",
    closed: "Offer is no longer pending",
    forbidden: "This offer belongs to another player",
    "sender-missing-card": "Sender no longer owns that card",
    "recipient-missing-card": "You no longer own the requested card",
    "already-owned": "A player already owns the card they would receive",
    "invalid-action": "Unknown action",
  };
  return NextResponse.json({ error: errors[result] ?? "Trade could not be completed" }, {
    status: result === "forbidden" ? 403 : result === "missing" ? 404 : 409,
  });
}
