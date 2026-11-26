import { redis } from "./redis";

// One receipt can buy one product. Fulfilment and consumption commit together,
// so a crash cannot burn a receipt without granting the purchased entitlement.
// Check the old endpoint-specific keys as well, including historical purchases.
export const FULFILL_PAYMENT_SCRIPT = `
local kind, buyer, item = ARGV[1], ARGV[2], ARGV[3]
local raw = redis.call('GET', KEYS[1])
if raw then
  local prior = cjson.decode(raw)
  if prior.kind == kind and prior.buyer == buyer and prior.item == item then return 'already' end
  return 'used'
end
local cardUsed = redis.call('EXISTS', KEYS[2]) == 1
local passUsed = redis.call('EXISTS', KEYS[3]) == 1
if cardUsed or passUsed then
  if kind == 'card' and cardUsed and not passUsed and redis.call('SISMEMBER', KEYS[4], item) == 1 then return 'already' end
  if kind == 'pass' and passUsed and not cardUsed then
    local old = redis.call('GET', KEYS[5])
    if old then
      local ok, p = pcall(cjson.decode, old)
      if ok and type(p) == 'string' then ok, p = pcall(cjson.decode, p) end
      if ok and type(p) == 'table' and p.txHash == ARGV[6] and p.plan == item then return 'already' end
    end
  end
  return 'used'
end
if kind == 'card' then
  redis.call('SADD', KEYS[4], item)
  redis.call('SET', KEYS[2], '1')
else
  local now = tonumber(ARGV[4])
  local expiry = now
  local old = redis.call('GET', KEYS[5])
  if old then
    local ok, p = pcall(cjson.decode, old)
    if ok and type(p) == 'string' then ok, p = pcall(cjson.decode, p) end
    if ok and type(p) == 'table' then expiry = math.max(now, tonumber(p.expiry) or now) end
  end
  expiry = expiry + tonumber(ARGV[5])
  local ttl = math.ceil((expiry - now) / 1000) + 86400
  redis.call('SET', KEYS[5], cjson.encode({expiry=expiry, plan=item, txHash=ARGV[6]}), 'EX', ttl)
  redis.call('SET', KEYS[3], '1')
end
redis.call('SET', KEYS[1], cjson.encode({kind=kind, buyer=buyer, item=item}))
return 'granted'
`;

export async function fulfillPayment(input: {
  kind: "card" | "pass"; address: string; item: string; txHash: string; durationMs?: number;
}): Promise<"granted" | "already" | "used"> {
  const address = input.address.toLowerCase();
  const hash = input.txHash.toLowerCase();
  const result = await redis.eval<string>(FULFILL_PAYMENT_SCRIPT, [
    `payment:${hash}`, `black-market-tx:${hash}`, `season-pass-tx:${hash}`,
    `owned-premium:${address}`, `season-pass:${address}`,
  ], [input.kind, address, input.item, Date.now(), input.durationMs ?? 0, hash]);
  if (result !== "granted" && result !== "already" && result !== "used") {
    throw new Error("Payment ledger unavailable");
  }
  return result;
}
