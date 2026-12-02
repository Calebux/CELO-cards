import { NextRequest, NextResponse } from "next/server";
import { requireOpsSession } from "../../../lib/admin";
import { redis } from "../../../lib/redis";
import { falconPayConfigured, falconPayLive } from "../../../lib/falconpay";
import {
  AirtimeError,
  airtimeDailyCapNgn,
  airtimeMilestones,
  airtimeRewardsEnabled,
  checkAirtimeReward,
  lagosDay,
  listAirtimeRewards,
  sendAirtimeReward,
  waiveAirtimeReward,
  type AirtimeReward,
} from "../../../lib/airtimeStreak";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

// Ops never needs the full number on screen; the last four digits identify it.
const redact = <T extends AirtimeReward>(r: T) => ({ ...r, phone: undefined, hasPhone: Boolean(r.phone) });

export async function GET(req: NextRequest) {
  const auth = await requireOpsSession(req);
  if (auth instanceof NextResponse) return auth;
  const rows = await listAirtimeRewards();
  const spentToday = Number((await redis.get<number>(`airtime:spent:${lagosDay()}`)) ?? 0);
  return NextResponse.json({
    enabled: airtimeRewardsEnabled(),
    provider: falconPayConfigured() ? (falconPayLive() ? "live" : "sandbox") : "not configured",
    milestones: airtimeMilestones(),
    dailyCapNgn: airtimeDailyCapNgn(),
    spentTodayNgn: spentToday,
    rewards: rows.map(redact),
  });
}

export async function POST(req: NextRequest) {
  const auth = await requireOpsSession(req);
  if (auth instanceof NextResponse) return auth;
  let body: { action?: unknown; id?: unknown };
  try {
    body = await req.json() as typeof body;
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }
  const id = typeof body?.id === "string" ? body.id : "";
  try {
    if (body?.action === "send") {
      if (!falconPayConfigured()) return NextResponse.json({ error: "FALCONPAY_API_KEY is not set." }, { status: 503 });
      return NextResponse.json({ reward: redact(await sendAirtimeReward(id, auth)) });
    }
    if (body?.action === "check") return NextResponse.json({ reward: redact(await checkAirtimeReward(id)) });
    if (body?.action === "waive") return NextResponse.json({ reward: redact(await waiveAirtimeReward(id, auth)) });
    return NextResponse.json({ error: "Unknown action" }, { status: 400 });
  } catch (err) {
    if (err instanceof AirtimeError) return NextResponse.json({ error: err.message }, { status: err.status });
    return NextResponse.json({ error: err instanceof Error ? err.message : "Airtime action failed" }, { status: 500 });
  }
}
