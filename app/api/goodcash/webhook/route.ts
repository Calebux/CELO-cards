import { NextResponse } from "next/server";
import { handleGoodCashWebhook } from "../../../lib/goodcash";

export const dynamic = "force-dynamic";

// GoodCash signs every webhook (GoodCash-Signature over the raw body). How to
// register this URL and get the secret: see lib/goodcash.ts.
export async function POST(req: Request) {
  const { status, body } = await handleGoodCashWebhook(await req.text(), req.headers.get("goodcash-signature"));
  return NextResponse.json(body, { status });
}
