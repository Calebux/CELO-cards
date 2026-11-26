import { randomBytes } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { redis, isRedisConfigured } from "../../lib/redis";
import { playerRequestAllowed, validPlayerAddress } from "../../lib/playerAuth";
import { GAMEPLAY_COOKIE, GAMEPLAY_SECONDS, gameplayKey, type GameplaySession } from "../../lib/gameplayAuth";
import { checkRateLimit } from "../../lib/rateLimit";

export async function POST(req: NextRequest) {
  if (!playerRequestAllowed(req)) return NextResponse.json({ error: "Invalid request origin" }, { status: 403 });
  if (!isRedisConfigured) return NextResponse.json({ error: "The arena is temporarily unavailable" }, { status: 503 });
  const body = await req.json().catch(() => null);
  if (!validPlayerAddress(body?.address)) return NextResponse.json({ error: "Invalid address" }, { status: 400 });
  const address = body.address.toLowerCase();
  const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? "unknown";
  if (!(await checkRateLimit(`gameplay-session:${ip}`, 30, 300))) return NextResponse.json({ error: "Please retry shortly" }, { status: 429 });
  const existing = req.cookies.get(GAMEPLAY_COOKIE)?.value;
  const saved = existing && /^[a-f0-9]{64}$/.test(existing) ? await redis.get<GameplaySession>(gameplayKey(existing)) : null;
  // Preserve the browser's binding across reloads and account switches. This
  // cookie is deliberately separate from the verified player session.
  const token = saved && saved.expiresAt > Date.now() ? existing! : randomBytes(32).toString("hex");
  await redis.set(gameplayKey(token), { address, expiresAt: Date.now() + GAMEPLAY_SECONDS * 1000 }, { ex: GAMEPLAY_SECONDS });
  const response = NextResponse.json({ ready: true }, { headers: { "Cache-Control": "no-store" } });
  response.cookies.set(GAMEPLAY_COOKIE, token, { httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "strict", path: "/", maxAge: GAMEPLAY_SECONDS });
  return response;
}
