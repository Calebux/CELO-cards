import { NextRequest, NextResponse } from "next/server";
import { sweepPendingReferrals } from "../../../lib/referralLedger";
import { sweepOwedMilestones } from "../../../lib/referralPayout";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

// Counts pending referrals whose invitee has since verified and played, so no
// invite depends on someone reopening the app. Oldest first, 100 per run.
export async function GET(req: NextRequest) {
  const secret = process.env.CRON_SECRET;
  if (!secret || req.headers.get("authorization") !== `Bearer ${secret}`) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  // Then pay G$ milestones that were held back (monthly cap, unverified referrer, price or RPC hiccup).
  try { return NextResponse.json({ invites: await sweepPendingReferrals(), milestones: await sweepOwedMilestones() }); }
  catch { return NextResponse.json({ error: "Referral sweep stopped; pending invites stay saved for the next run" }, { status: 503 }); }
}
