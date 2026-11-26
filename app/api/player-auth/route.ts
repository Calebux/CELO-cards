import { randomBytes } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { createPublicClient, http, verifyTypedData } from "viem";
import { celo } from "viem/chains";
import { redis, isRedisConfigured } from "../../lib/redis";
import { checkRateLimit } from "../../lib/rateLimit";
import { CUSD_CONTRACT, USDC_CONTRACT, USDT_CONTRACT } from "../../lib/cusd";
import { PLAYER_AUTH_DOMAIN, PLAYER_AUTH_TYPES, PLAYER_CHALLENGE_SECONDS, PLAYER_SESSION_SECONDS, playerAuthMessage, playerAuthTransactionData, type PlayerChallenge } from "../../lib/playerAuthMessage";
import { PLAYER_CHALLENGE_COOKIE, PLAYER_SESSION_COOKIE, playerChallengeKey, playerSessionKey, playerSessionAddress, playerRequestAllowed, validPlayerAddress } from "../../lib/playerAuth";

export const dynamic = "force-dynamic";
const client = createPublicClient({ chain: celo, transport: http() });
const tokens = [CUSD_CONTRACT, USDC_CONTRACT, USDT_CONTRACT].map(v => v.toLowerCase());
const cookieOptions = { httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "strict" as const, path: "/" };
const CONSUME_CHALLENGE_SCRIPT = `
if redis.call('GET', KEYS[1]) ~= ARGV[1] then return 0 end
redis.call('DEL', KEYS[1])
return 1
`;

export async function GET(req: NextRequest) {
  if (!isRedisConfigured) return NextResponse.json({ error: "Authentication unavailable" }, { status: 503 });
  if (!playerRequestAllowed(req)) return NextResponse.json({ error: "Invalid request origin" }, { status: 403 });
  const address = req.nextUrl.searchParams.get("address")?.toLowerCase();
  if (!validPlayerAddress(address)) return NextResponse.json({ error: "Invalid address" }, { status: 400 });
  if (await playerSessionAddress(req) === address) return NextResponse.json({ authenticated: true });
  const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? "unknown";
  if (!(await checkRateLimit(`player-auth:${ip}`, 20, 300))) return NextResponse.json({ error: "Too many verification attempts" }, { status: 429 });
  const token = randomBytes(32).toString("hex");
  const challenge: PlayerChallenge = { address, origin: req.nextUrl.origin, nonce: randomBytes(32).toString("hex"), issuedAt: Date.now() };
  // Store a string to make atomic compare-and-delete independent of Redis JSON encoding.
  await redis.set(playerChallengeKey(token), JSON.stringify(challenge), { ex: PLAYER_CHALLENGE_SECONDS });
  const response = NextResponse.json({ challenge });
  response.cookies.set(PLAYER_CHALLENGE_COOKIE, token, { ...cookieOptions, maxAge: PLAYER_CHALLENGE_SECONDS });
  return response;
}

export async function POST(req: NextRequest) {
  if (!isRedisConfigured) return NextResponse.json({ error: "Authentication unavailable" }, { status: 503 });
  if (!playerRequestAllowed(req)) return NextResponse.json({ error: "Invalid request origin" }, { status: 403 });
  const token = req.cookies.get(PLAYER_CHALLENGE_COOKIE)?.value;
  if (!token || !/^[a-f0-9]{64}$/.test(token)) return NextResponse.json({ error: "Verification expired" }, { status: 401 });
  const stored = await redis.get<string | PlayerChallenge>(playerChallengeKey(token));
  if (!stored) return NextResponse.json({ error: "Verification expired" }, { status: 401 });
  const challenge: PlayerChallenge = typeof stored === "string" ? JSON.parse(stored) : stored;
  if (challenge.origin !== req.nextUrl.origin || Date.now() - challenge.issuedAt > PLAYER_CHALLENGE_SECONDS * 1000) {
    return NextResponse.json({ error: "Verification expired" }, { status: 401 });
  }
  let body: { signature?: string; txHash?: string };
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }
  if (!(await checkRateLimit(`player-auth-verify:${token}`, 40, 300))) return NextResponse.json({ error: "Too many attempts" }, { status: 429 });
  if (!body || typeof body !== "object") return NextResponse.json({ error: "Invalid body" }, { status: 400 });
  let valid = false;
  if (typeof body.signature === "string" && /^0x[0-9a-fA-F]{130}$/.test(body.signature)) {
    valid = await verifyTypedData({ address: challenge.address, domain: PLAYER_AUTH_DOMAIN, types: PLAYER_AUTH_TYPES,
      primaryType: "AccountSession", message: playerAuthMessage(challenge), signature: body.signature as `0x${string}` }).catch(() => false);
  } else if (typeof body.txHash === "string" && /^0x[0-9a-fA-F]{64}$/.test(body.txHash)) {
    const hash = body.txHash as `0x${string}`;
    const [tx, receipt] = await Promise.all([
      client.getTransaction({ hash }).catch(() => null),
      client.getTransactionReceipt({ hash }).catch(() => null),
    ]);
    if (!receipt) return NextResponse.json({ error: "Confirmation pending", pending: true }, { status: 202 });
    valid = !!tx && receipt.status === "success" && tx.from.toLowerCase() === challenge.address &&
      tokens.includes(tx.to?.toLowerCase() ?? "") && tx.value === 0n && tx.input === playerAuthTransactionData(challenge);
  }
  if (!valid) return NextResponse.json({ error: "Could not verify account ownership" }, { status: 401 });
  // Upstash serializes string values verbatim. Only one concurrent login can
  // exchange this browser challenge, even if its proof is replayed.
  const consumed = await redis.eval<number>(CONSUME_CHALLENGE_SCRIPT, [playerChallengeKey(token)], [JSON.stringify(challenge)]);
  if (consumed !== 1) return NextResponse.json({ error: "Verification already used" }, { status: 409 });
  const sessionToken = randomBytes(32).toString("hex");
  await redis.set(playerSessionKey(sessionToken), { address: challenge.address, expiresAt: Date.now() + PLAYER_SESSION_SECONDS * 1000 }, { ex: PLAYER_SESSION_SECONDS });
  const response = NextResponse.json({ authenticated: true });
  response.cookies.set(PLAYER_SESSION_COOKIE, sessionToken, { ...cookieOptions, maxAge: PLAYER_SESSION_SECONDS });
  response.cookies.delete(PLAYER_CHALLENGE_COOKIE);
  return response;
}
