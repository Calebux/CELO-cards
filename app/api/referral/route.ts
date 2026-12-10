import { NextRequest, NextResponse } from "next/server";
import { getReferral, applyReferral, registerReferralCode, referralLink, spendReferralCookie, REFERRAL_COOKIE } from "../../lib/referral";
import { settleReferral, settleIfPending, referralStatus, referrerCounts, pendingAmong } from "../../lib/referralLedger";
import { payoutsEnabled, milestoneProgress, ngnPerG, gForNgn, MILESTONE_FRIENDS, MILESTONE_NGN } from "../../lib/referralPayout";
import { checkRateLimit } from "../../lib/rateLimit";
import { redis } from "../../lib/redis";

export const dynamic = "force-dynamic";

// GET /api/referral?address=0x...
export async function GET(req: NextRequest) {
  const address = req.nextUrl.searchParams.get("address")?.toLowerCase();
  if (!address || !/^0x[0-9a-f]{40}$/.test(address)) {
    return NextResponse.json({ error: "Invalid address" }, { status: 400 });
  }

  // Register the code on read so lookups work for the referrer
  const code = await registerReferralCode(address);

  // A link may have left a code behind that the browser never got to spend —
  // it only spends one where ReferralCapture is mounted. This request already
  // knows the address, so finish it here rather than leave it parked.
  const spent = await spendReferralCookie(
    req.cookies.get(REFERRAL_COOKIE)?.value,
    address,
  ).catch(() => null);

  // Opening the card is a reason to check: this user's own invite, and up to
  // ten of the invites they sent. Failures just leave them for the cron sweep.
  await settleIfPending(address).catch(() => null);
  const before = await getReferral(address);
  const mine = (await pendingAmong(before.referrals).catch(() => [] as string[])).slice(0, 10);
  await Promise.all(mine.map((r) => settleReferral(r).catch(() => null)));

  const data = await getReferral(address);
  const [status, counts] = await Promise.all([
    referralStatus(address).catch(() => "none" as const),
    referrerCounts(data.referrals).catch(() => ({ counted: data.referrals.length, pending: 0, notCounted: 0 })),
  ]);

  // G$ reward progress. Shown only while payouts are switched on, so the card
  // never advertises a reward the server would not pay.
  let reward = null;
  if (payoutsEnabled()) {
    const p = await milestoneProgress(address).catch(() => null);
    if (p) {
      const nextRewardG = await ngnPerG().then((r) => gForNgn(MILESTONE_NGN, r)).catch(() => null);
      reward = {
        counted: p.counted,
        perReward: MILESTONE_FRIENDS,
        towardNext: p.counted % MILESTONE_FRIENDS,
        nextRewardG,
        paidCount: p.paid.filter((m) => m.status === "paid").length,
        paidG: p.paid.reduce((t, m) => t + (m.status === "paid" ? m.amountG ?? 0 : 0), 0),
      };
    }
  }

  // The retired ₦700 programme stays ops-only (/api/referral/ops). The G$
  // reward below is automatic and open to every web referrer, so it is shown.
  // The link is what actually gets shared — a code someone has to retype is
  // where the old flow lost people. Built here so every surface shares the
  // same URL shape.
  // `status` is this user's own invite; `counted`/`pending` are the invites
  // they sent. Only counted ones have paid points.
  const res = NextResponse.json({ ...data, code, link: referralLink(code), status, ...counts, reward });
  // Spent or refused, the cookie has done its job and should not ride along.
  if (spent) res.cookies.delete(REFERRAL_COOKIE);
  return res;
}

// POST /api/referral — apply a referral code
// Body: { address: string; code: string }
export async function POST(req: NextRequest) {
  let body: { address?: string; code?: string };
  try {
    body = await req.json() as typeof body;
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const address = body.address?.toLowerCase();
  if (!address || !/^0x[0-9a-f]{40}$/.test(address)) {
    return NextResponse.json({ error: "Invalid address" }, { status: 400 });
  }

  const code = body.code?.toLowerCase().trim();
  if (!code || code.length < 6) {
    return NextResponse.json({ error: "Invalid referral code" }, { status: 400 });
  }

  const allowed = await checkRateLimit(`ratelimit:referral:${address}`, 5, 300);
  if (!allowed) {
    return NextResponse.json({ error: "Too many requests. Please wait before trying again." }, { status: 429 });
  }

  const result = await applyReferral(address, code);
  if (result.ok) {
    await redis.incr("referral:applied:manual").catch(() => {});
  }
  if (!result.ok) {
    return NextResponse.json({ error: result.error }, { status: 409 });
  }

  // Pending, not paid: points arrive once the invite counts (verified, new,
  // finished a match). Check now in case this player already qualifies.
  const settled = await settleReferral(address).catch(() => null);
  return NextResponse.json({ ok: true, status: settled?.status === "credited" ? "counted" : "pending" });
}
