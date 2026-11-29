import { NextRequest, NextResponse } from "next/server";
import { redis, isRedisConfigured } from "./redis";

export const PLAYER_SESSION_COOKIE = "ao_player_session";
export const PLAYER_CHALLENGE_COOKIE = "ao_player_challenge";
export const playerSessionKey = (token: string) => `player-auth:session:${token}`;
export const playerChallengeKey = (token: string) => `player-auth:challenge:${token}`;
export const validPlayerAddress = (value: unknown): value is `0x${string}` =>
  typeof value === "string" && /^0x[0-9a-fA-F]{40}$/.test(value);

export function playerRequestAllowed(req: NextRequest): boolean {
  const origin = req.headers.get("origin");
  return req.headers.get("x-ao-request") === "1" && (!origin || origin === req.nextUrl.origin);
}

export async function playerSessionAddress(req: NextRequest): Promise<string | null> {
  if (!isRedisConfigured) throw new Error("Player authentication storage unavailable");
  const token = req.cookies.get(PLAYER_SESSION_COOKIE)?.value;
  if (!token || !/^[a-f0-9]{64}$/.test(token)) return null;
  const session = await redis.get<{ address: string; expiresAt: number }>(playerSessionKey(token));
  return session && validPlayerAddress(session.address) && session.expiresAt > Date.now() ? session.address.toLowerCase() : null;
}

export async function requirePlayerSession(req: NextRequest, address?: string | null): Promise<string | NextResponse> {
  if (!playerRequestAllowed(req)) return NextResponse.json({ error: "Invalid request origin" }, { status: 403 });
  try {
    const authenticated = await playerSessionAddress(req);
    if (!authenticated) return NextResponse.json({ error: "Confirm your account to continue", code: "PLAYER_AUTH_REQUIRED" }, { status: 401 });
    if (address && authenticated !== address.toLowerCase()) {
      return NextResponse.json({ error: "Account does not match this player", code: "PLAYER_AUTH_REQUIRED" }, { status: 401 });
    }
    return authenticated;
  } catch {
    return NextResponse.json({ error: "Account verification is temporarily unavailable" }, { status: 503 });
  }
}
