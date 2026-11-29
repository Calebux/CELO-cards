import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";

// Keep old clients from deploying, controlling, or playing through retired routes.
export async function POST() {
  return NextResponse.json({ error: "Agent gameplay has been retired", code: "AGENTS_RETIRED" }, { status: 410 });
}
