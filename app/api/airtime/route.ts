import { NextRequest, NextResponse } from "next/server";
import { requirePlayerSession } from "../../lib/playerAuth";
import { checkRateLimit } from "../../lib/rateLimit";
import { isNetwork, normalizeNigerianPhone } from "../../lib/falconpay";
import { AirtimeError, claimAirtimeReward, playerAirtimeView } from "../../lib/airtimeStreak";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// GET /api/airtime?address=0x… — streak, milestones and claim status (no phone numbers).
export async function GET(req: NextRequest) {
  const address = req.nextUrl.searchParams.get("address")?.toLowerCase();
  if (!address || !/^0x[0-9a-f]{40}$/.test(address)) {
    return NextResponse.json({ error: "Invalid address" }, { status: 400 });
  }
  return NextResponse.json(await playerAirtimeView(address), { headers: { "Cache-Control": "no-store" } });
}

// POST /api/airtime { address, milestone, phone, network } — queue a reward for ops to send.
export async function POST(req: NextRequest) {
  let body: { address?: unknown; milestone?: unknown; phone?: unknown; network?: unknown };
  try {
    body = await req.json() as typeof body;
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }
  if (!body || typeof body !== "object") return NextResponse.json({ error: "Invalid body" }, { status: 400 });
  const address = typeof body.address === "string" ? body.address.toLowerCase() : "";
  if (!/^0x[0-9a-f]{40}$/.test(address)) return NextResponse.json({ error: "Invalid address" }, { status: 400 });

  // Money: a gameplay session is not proof of the wallet, so this needs the full confirmation.
  const authenticated = await requirePlayerSession(req, address);
  if (typeof authenticated !== "string") return authenticated;

  if (!(await checkRateLimit(`ratelimit:airtime:${address}`, 6, 3600))) {
    return NextResponse.json({ error: "Too many requests. Please wait before trying again." }, { status: 429 });
  }
  const phone = normalizeNigerianPhone(body.phone);
  if (!phone) return NextResponse.json({ error: "Enter a Nigerian mobile number, e.g. 0803 123 4567." }, { status: 400 });
  if (!isNetwork(body.network)) return NextResponse.json({ error: "Choose your network." }, { status: 400 });
  const milestone = Number(body.milestone);
  if (!Number.isInteger(milestone)) return NextResponse.json({ error: "Unknown reward." }, { status: 400 });

  try {
    const reward = await claimAirtimeReward({ address, milestone, phone, network: body.network });
    return NextResponse.json({ ok: true, status: reward.status, amountNgn: reward.amountNgn });
  } catch (err) {
    if (err instanceof AirtimeError) return NextResponse.json({ error: err.message }, { status: err.status });
    return NextResponse.json({ error: "Couldn't save your reward. Please retry." }, { status: 503 });
  }
}
