import { redis } from "./redis";

// A durable reservation precedes the irreversible send. Unknown/failed sends
// remain reserved: an operator must reconcile them rather than risk a retry
// spending twice. These limits include fees by bounding transaction count.
export const RESERVE_SPONSORSHIP_SCRIPT = `
if redis.call('EXISTS', KEYS[1]) == 1 then return 'reserved' end
if tonumber(redis.call('GET', KEYS[2]) or '0') >= tonumber(ARGV[1]) then return 'limit' end
if tonumber(redis.call('GET', KEYS[3]) or '0') >= tonumber(ARGV[2]) then return 'limit' end
redis.call('INCR', KEYS[2])
redis.call('EXPIRE', KEYS[2], 172800)
redis.call('INCR', KEYS[3])
redis.call('EXPIRE', KEYS[3], 172800)
redis.call('SET', KEYS[1], 'reserved')
return 'ok'
`;
export async function reserveSponsorship(matchId: string, role: string, address: string) {
  const day = new Date().toISOString().slice(0, 10);
  const result = await redis.eval<string>(RESERVE_SPONSORSHIP_SCRIPT,
    [`sponsor-intent:${matchId}:${role}`, `sponsor-day:${day}`, `sponsor-player:${day}:${address.toLowerCase()}`],
    [100, 10]);
  if (!["ok", "reserved", "limit"].includes(result)) throw new Error("Sponsorship storage unavailable");
  return result;
}
