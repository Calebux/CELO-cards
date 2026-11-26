import { redis } from "./redis";

export const CLAIM_USERNAME_SCRIPT = `
local owner = redis.call('GET', KEYS[2])
if owner and owner ~= ARGV[1] then return 0 end
local previous = redis.call('GET', KEYS[1])
if previous and string.lower(previous) ~= string.lower(ARGV[2]) then
  local oldKey = 'user:name:' .. string.lower(previous)
  if redis.call('GET', oldKey) == ARGV[1] then redis.call('DEL', oldKey) end
end
redis.call('SET', KEYS[1], ARGV[2])
redis.call('SET', KEYS[2], ARGV[1])
return 1
`;

export async function claimUsername(address: string, name: string): Promise<boolean> {
  const result = await redis.eval<number>(CLAIM_USERNAME_SCRIPT,
    [`user:addr:${address}`, `user:name:${name.toLowerCase()}`], [address, name]);
  if (result !== 0 && result !== 1) throw new Error("Username storage unavailable");
  return result === 1;
}
