import { redis } from "./redis";
import { randomUUID } from "node:crypto";

export type TradeOffer = {
  id: string;
  fromAddress: string;
  toAddress: string;
  offeredCardId: string;
  requestedCardId: string | null; // null = gift (no card requested back)
  status: "pending" | "accepted" | "declined" | "cancelled";
  createdAt: number;
  updatedAt: number;
};

const TRADE_TTL = 60 * 60 * 24 * 7; // 7 days

function tradeKey(id: string) {
  return `trade:${id}`;
}

function outboxKey(address: string) {
  return `trades:outbox:${address.toLowerCase()}`;
}

function inboxKey(address: string) {
  return `trades:inbox:${address.toLowerCase()}`;
}

export async function createTradeOffer(
  fromAddress: string,
  toAddress: string,
  offeredCardId: string,
  requestedCardId: string | null
): Promise<TradeOffer> {
  const id = randomUUID();
  const offer: TradeOffer = {
    id,
    fromAddress: fromAddress.toLowerCase(),
    toAddress: toAddress.toLowerCase(),
    offeredCardId,
    requestedCardId,
    status: "pending",
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };

  await Promise.all([
    redis.set(tradeKey(id), offer, { ex: TRADE_TTL }),
    redis.lpush(outboxKey(fromAddress), id),
    redis.lpush(inboxKey(toAddress), id),
    redis.expire(outboxKey(fromAddress), TRADE_TTL),
    redis.expire(inboxKey(toAddress), TRADE_TTL),
  ]);

  return offer;
}

export async function getTradeOffer(id: string): Promise<TradeOffer | null> {
  return redis.get<TradeOffer>(tradeKey(id));
}

export async function updateTradeStatus(
  id: string,
  status: TradeOffer["status"]
): Promise<TradeOffer | null> {
  const offer = await getTradeOffer(id);
  if (!offer) return null;
  const updated = { ...offer, status, updatedAt: Date.now() };
  await redis.set(tradeKey(id), updated, { ex: TRADE_TTL });
  return updated;
}

// Check the current offer and both owners in the same transaction that moves
// the cards. A per-offer lock cannot protect two offers for the same card.
export const APPLY_TRADE_SCRIPT = `
local raw = redis.call('GET', KEYS[1])
if not raw then return 'missing' end
local offer = cjson.decode(raw)
if offer.status ~= 'pending' then return 'closed' end
local actor, action = ARGV[1], ARGV[2]
if action == 'cancel' then
  if actor ~= offer.fromAddress then return 'forbidden' end
  offer.status = 'cancelled'
elseif action == 'decline' or action == 'accept' then
  if actor ~= offer.toAddress then return 'forbidden' end
  if action == 'accept' then
    local sender = 'owned-premium:' .. offer.fromAddress
    local recipient = 'owned-premium:' .. offer.toAddress
    if redis.call('SISMEMBER', sender, offer.offeredCardId) == 0 then return 'sender-missing-card' end
    local swap = type(offer.requestedCardId) == 'string' and offer.requestedCardId ~= ''
    if swap and redis.call('SISMEMBER', recipient, offer.requestedCardId) == 0 then return 'recipient-missing-card' end
    if redis.call('SISMEMBER', recipient, offer.offeredCardId) == 1 then return 'already-owned' end
    if swap and redis.call('SISMEMBER', sender, offer.requestedCardId) == 1 then return 'already-owned' end
    redis.call('SREM', sender, offer.offeredCardId)
    redis.call('SADD', recipient, offer.offeredCardId)
    if swap then
      redis.call('SREM', recipient, offer.requestedCardId)
      redis.call('SADD', sender, offer.requestedCardId)
    end
    offer.status = 'accepted'
  else
    offer.status = 'declined'
  end
else return 'invalid-action' end
offer.updatedAt = tonumber(ARGV[3])
redis.call('SET', KEYS[1], cjson.encode(offer), 'EX', ARGV[4])
return 'ok'
`;

export async function applyTradeAction(id: string, address: string, action: string): Promise<string> {
  return redis.eval<string>(APPLY_TRADE_SCRIPT, [tradeKey(id)], [address.toLowerCase(), action, Date.now(), TRADE_TTL]);
}

async function resolveOffers(ids: string[]): Promise<TradeOffer[]> {
  if (!ids.length) return [];
  const offers = await Promise.all(ids.map(id => getTradeOffer(id)));
  return offers.filter((o): o is TradeOffer => o !== null);
}

export async function getInbox(address: string): Promise<TradeOffer[]> {
  const ids = await redis.lrange<string>(inboxKey(address), 0, 49);
  return resolveOffers(ids);
}

export async function getOutbox(address: string): Promise<TradeOffer[]> {
  const ids = await redis.lrange<string>(outboxKey(address), 0, 49);
  return resolveOffers(ids);
}
