export const runtime = "nodejs";
export const dynamic = "force-dynamic";

import { NextRequest, NextResponse } from "next/server";
import { requireOpsSession } from "../../lib/admin";
import { getGoodBuildersMetrics } from "../../lib/goodbuildersMetrics";

export async function GET(req: NextRequest) {
  const session = await requireOpsSession(req);
  if (session instanceof NextResponse) return session;

  // Ops shows only the GoodDollar on-chain usage snapshot.
  const goodBuilders = await getGoodBuildersMetrics();
  return NextResponse.json({ goodBuilders });
}
