import { redis } from "./redis";

// Shared by house starts/resolution and ranked entry. Reservation is bound to
// wallet + mode + match, so retries neither spend twice nor open a free path.
export const ADMIT_GAME_SCRIPT = `
if redis.call('EXISTS', KEYS[1]) == 1 then return 1 end
local pass = redis.call('GET', KEYS[2])
local paid = false
if pass then
  local ok, p = pcall(cjson.decode, pass)
  if ok and type(p) == 'string' then ok, p = pcall(cjson.decode, p) end
  paid = ok and type(p) == 'table' and (tonumber(p.expiry) or 0) >= tonumber(ARGV[1])
end
if not paid then
  local used = tonumber(redis.call('GET', KEYS[3]) or '0')
  if used >= 2 then return 0 end
  redis.call('INCR', KEYS[3])
end
redis.call('SET', KEYS[1], '1', 'EX', 2592000)
return 1
`;

export async function admitGame(address: string, matchId: string, mode: "house" | "ranked"): Promise<boolean> {
  const addr = address.toLowerCase();
  const result = await redis.eval<number>(ADMIT_GAME_SCRIPT, [
    `game-admission:${mode}:${addr}:${matchId}`, `season-pass:${addr}`, `free-games:${addr}`,
  ], [Date.now()]);
  if (result !== 0 && result !== 1) throw new Error("Game admission unavailable");
  return result === 1;
}
