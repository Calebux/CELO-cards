import { NextRequest, NextResponse } from "next/server";
import { ensureCashOutGas } from "../../../lib/goodcash";
import { requirePlayerSession } from "../../../lib/playerAuth";
import { checkRateLimit } from "../../../lib/rateLimit";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Called just before a cash-out: top the player's own wallet up with a little
 * CELO for the fee, from GoodDollar's free faucet. Only ever to the signed-in
 * player's wallet, and rate-limited, because the treasury pays to ask.
 */
export async function POST(req: NextRequest) {
  const address = await requirePlayerSession(req);
  if (address instanceof NextResponse) return address;
  if (!(await checkRateLimit(`ratelimit:goodcash-gas:${address}`, 5, 600))) {
    return NextResponse.json({ error: "Too many tries. Wait a few minutes." }, { status: 429 });
  }
  try {
    return NextResponse.json({ ready: await ensureCashOutGas(address as `0x${string}`) });
  } catch {
    // The wallet may still have enough CELO; let the cash-out go ahead.
    return NextResponse.json({ ready: false });
  }
}
