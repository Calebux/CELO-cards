import { createHash } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { redis, isRedisConfigured } from "./redis";
import { playerRequestAllowed, playerSessionAddress, validPlayerAddress } from "./playerAuth";

export const GAMEPLAY_COOKIE = "ao_gameplay";
export const GAMEPLAY_SECONDS = 30 * 24 * 60 * 60;
export const gameplayKey = (token: string) => `gameplay-session:${token}`;
// binding: null when the request carries a confirmed player session.
// browserBinding: this browser's game-session cookie for the same address, if
// any — stored on new matches so the match survives the 12h confirmation
// lapsing mid-run (the cookie then takes over and still matches).
export type GameplayIdentity = { address: string; binding: string | null; browserBinding: string | null };
export type GameplaySession = { address: string; expiresAt: number };

// This session controls a browser's matches, NOT its wallet assets. Never use
// it for transfers, account edits, claims, or as proof of wallet ownership.
export async function gameplayIdentity(req: NextRequest, address?: string | null): Promise<GameplayIdentity | null> {
  const verified = await playerSessionAddress(req);
  const cookie = await browserGameplaySession(req);
  if (verified && (!address || verified === address.toLowerCase())) {
    return { address: verified, binding: null, browserBinding: cookie?.address === verified ? cookie.binding : null };
  }
  if (!cookie) return null;
  return { address: cookie.address, binding: cookie.binding, browserBinding: cookie.binding };
}

async function browserGameplaySession(req: NextRequest): Promise<{ address: string; binding: string } | null> {
  const token = req.cookies.get(GAMEPLAY_COOKIE)?.value;
  if (!token || !/^[a-f0-9]{64}$/.test(token)) return null;
  const session = await redis.get<GameplaySession>(gameplayKey(token));
  if (!session || !validPlayerAddress(session.address) || session.expiresAt <= Date.now()) return null;
  return { address: session.address.toLowerCase(), binding: createHash("sha256").update(token).digest("hex") };
}

export async function requireGameplaySession(req: NextRequest, address?: string | null): Promise<GameplayIdentity | NextResponse> {
  if (!playerRequestAllowed(req)) return NextResponse.json({ error: "Invalid request origin" }, { status: 403 });
  try {
    if (!isRedisConfigured) throw new Error("Unavailable");
    const identity = await gameplayIdentity(req, address);
    if (!identity || (address && identity.address !== address.toLowerCase())) {
      return NextResponse.json({ error: "Connecting to the arena", code: "GAMEPLAY_SESSION_REQUIRED" }, { status: 401 });
    }
    return identity;
  } catch {
    return NextResponse.json({ error: "The arena is temporarily unavailable" }, { status: 503 });
  }
}

export function controlsGameplay(identity: GameplayIdentity | null, slot: { address?: string | null; gameplayBinding?: string } | null | undefined): boolean {
  if (!identity) return false;
  if (!slot?.address) return true;
  return slot.address.toLowerCase() === identity.address && (identity.binding === null || slot.gameplayBinding === identity.binding);
}

// The client answers GAMEPLAY_SESSION_MISMATCH by asking the player to confirm
// their account once (a signature) and retrying: a confirmed session controls
// every match of that address, so a lapsed binding never strands a player.
export const gameplayDenied = () => NextResponse.json({ error: "Confirm your account to continue this match.", code: "GAMEPLAY_SESSION_MISMATCH" }, { status: 403 });

/** The binding to store on a match slot this identity is claiming. */
export const bindingFor = (identity: GameplayIdentity) => identity.binding ?? identity.browserBinding ?? undefined;
