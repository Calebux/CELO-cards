import { NextRequest, NextResponse } from "next/server";
import { createPublicClient, createWalletClient, http, parseEventLogs } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { celo } from "viem/chains";
import { redis, getMatch, setMatch } from "../../../lib/redis";
import { ARENA_ADDRESS, ARENA_ABI, matchIdToBytes32 } from "../../../lib/arena";
import { WAGER_AMOUNT_CELO } from "../../../lib/cusd";
import { ServerMatch } from "../../../lib/serverMatch";
import { requireGameplaySession, controlsGameplay, gameplayDenied } from "../../../lib/gameplayAuth";
import { admitGame } from "../../../lib/gameAdmission";
import { reserveSponsorship } from "../../../lib/sponsorship";
import { withMatchLock } from "../../../lib/matchLock";
import { checkRateLimit } from "../../../lib/rateLimit";

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => null);
  if (!body || typeof body.address !== "string" || !/^0x[0-9a-fA-F]{40}$/.test(body.address) ||
      typeof body.matchId !== "string" || !/^[a-zA-Z0-9_-]{1,160}$/.test(body.matchId) ||
      !["host", "joiner"].includes(body.role) ||
      (body.txHash !== undefined && (typeof body.txHash !== "string" || !/^0x[0-9a-fA-F]{64}$/.test(body.txHash)))) {
    return NextResponse.json({ error: "Invalid request body" }, { status: 400 });
  }
  const identity = await requireGameplaySession(req, body.address);
  if (identity instanceof NextResponse) return identity;
  const address = identity.address;
  const { matchId } = body as { matchId: string };
  const role = body.role as "host" | "joiner";
  if (!(await checkRateLimit(`ratelimit:season-enter:${address}`, 10, 60))) return NextResponse.json({ error: "Too many requests" }, { status: 429 });
  const match = await getMatch<ServerMatch>(matchId);
  if (!match || match.mode !== "ranked" || match[role].address?.toLowerCase() !== address || match.completedAt || match.abortedBy) {
    return NextResponse.json({ error: "Active ranked player slot required" }, { status: 409 });
  }
  if (!controlsGameplay(identity, match[role])) return gameplayDenied();
  const entryKey = `season-pass-entry:${matchId}:${role}`;
  let txHash = await redis.get<`0x${string}`>(entryKey);
  const cached = !!txHash;
  const selfSigned = typeof body.txHash === "string";
  if (body.prepare === true) {
    if (txHash) return NextResponse.json({ ready: true, txHash });
    if (ARENA_ADDRESS === "0x0000000000000000000000000000000000000000") return NextResponse.json({ error: "Arena entry is not configured" }, { status: 503 });
    if (await redis.get(`sponsor-intent:${matchId}:${role}`)) return NextResponse.json({ error: "Sponsored entry is pending reconciliation. Do not send another payment." }, { status: 409 });
    if (!(await admitGame(address, matchId, "ranked"))) return NextResponse.json({ error: "Free games exhausted; a season pass is required" }, { status: 402 });
    return NextResponse.json({ ready: true, contract: ARENA_ADDRESS, amount: WAGER_AMOUNT_CELO.toString() });
  }
  if (!txHash) {
    if (!selfSigned && process.env.ENABLE_RANKED_SPONSORSHIP !== "true") {
      return NextResponse.json({ error: "Sponsored entries are temporarily unavailable" }, { status: 503 });
    }
    if (!(await admitGame(address, matchId, "ranked"))) return NextResponse.json({ error: "Free games exhausted; a season pass is required" }, { status: 402 });
    if (selfSigned) {
      txHash = body.txHash;
    } else {
      const treasuryKey = process.env.TREASURY_PRIVATE_KEY;
      if (!treasuryKey || ARENA_ADDRESS === "0x0000000000000000000000000000000000000000") return NextResponse.json({ error: "Sponsorship is not configured" }, { status: 503 });
      const reservation = await reserveSponsorship(matchId, role, address);
      if (reservation !== "ok") return NextResponse.json({ error: reservation === "limit" ? "Daily sponsorship limit reached" : "Entry is pending reconciliation" }, { status: reservation === "limit" ? 429 : 409 });
      try {
        const account = privateKeyToAccount(treasuryKey as `0x${string}`);
        const client = createWalletClient({ account, chain: celo, transport: http() });
        txHash = await client.writeContract({ address: ARENA_ADDRESS, abi: ARENA_ABI, functionName: "enterMatchWithCelo",
          args: [matchIdToBytes32(`${matchId}:${role}`)], value: WAGER_AMOUNT_CELO });
        // Never expire payment evidence: reusing a match ID must not pay again.
        await redis.set(entryKey, txHash);
      } catch {
        return NextResponse.json({ error: "Entry could not be confirmed; it will not be automatically resent" }, { status: 503 });
      }
    }
  }
  try {
    const publicClient = createPublicClient({ chain: celo, transport: http() });
    const receipt = await publicClient.getTransactionReceipt({ hash: txHash! }).catch(() => null);
    if (!receipt) return NextResponse.json({ error: "Entry confirmation pending", txHash }, { status: 409 });
    const treasuryKey = process.env.TREASURY_PRIVATE_KEY;
    const treasuryAddress = treasuryKey ? privateKeyToAccount(treasuryKey as `0x${string}`).address.toLowerCase() : null;
    const allowedPlayers = cached ? [address, treasuryAddress] : [selfSigned ? address : treasuryAddress];
    const expectedId = matchIdToBytes32(`${matchId}:${role}`).toLowerCase();
    const entries = parseEventLogs({ abi: ARENA_ABI, eventName: "MatchEntered", logs: receipt.logs });
    if (receipt.status !== "success" || !entries.some(l => l.address.toLowerCase() === ARENA_ADDRESS.toLowerCase() &&
      l.args.matchId.toLowerCase() === expectedId && allowedPlayers.includes(l.args.player.toLowerCase()))) {
      return NextResponse.json({ error: "Entry receipt does not match this player slot" }, { status: 403 });
    }
    await redis.set(entryKey, txHash);
    return withMatchLock<NextResponse>(matchId, async () => {
      const current = await getMatch<ServerMatch>(matchId);
      if (!current || current.mode !== "ranked" || current[role].address?.toLowerCase() !== address || current.completedAt || current.abortedBy) return NextResponse.json({ error: "Match is no longer active" }, { status: 409 });
      if (role === "host") { current.hostWagerTx = txHash!; current.hostWagerAmount = WAGER_AMOUNT_CELO.toString(); }
      else { current.joinerWagerTx = txHash!; current.joinerWagerAmount = WAGER_AMOUNT_CELO.toString(); }
      await setMatch(matchId, current);
      return NextResponse.json({ txHash, selfSigned });
    }, () => NextResponse.json({ error: "Match is busy; retry shortly" }, { status: 409 }));
  } catch {
    return NextResponse.json({ error: "Entry verification unavailable" }, { status: 503 });
  }
}
