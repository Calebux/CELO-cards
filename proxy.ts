import { NextRequest, NextResponse } from "next/server";
import { isPortraitReviewDeployment } from "./app/lib/portraitPreview";

export function proxy(request: NextRequest) {
  const path = request.nextUrl.pathname;
  if (!isPortraitReviewDeployment()) {
    // Rollout is explicit. Desktop keeps its current game; phone entry points
    // retain referral / OAuth / room query parameters when entering portrait.
    if (process.env.PORTRAIT_ENABLED === "1" && /Mobile|Android|iPhone|MiniPay/i.test(request.headers.get("user-agent") ?? "")) {
      const pages: Record<string, string> = { "/": "", "/create": "create", "/join": "join", "/profile": "profile", "/black-market": "market", "/leaderboard": "leaderboard", "/trade": "trade", "/tournament": "tournament" };
      if (path in pages) {
        const target = request.nextUrl.clone(); target.pathname = "/portrait"; target.hash = pages[path];
        return NextResponse.redirect(target);
      }
    }
    return NextResponse.next();
  }
  // The review deployment never reaches account, payment, game or cron APIs,
  // even if project-level preview credentials are accidentally inherited.
  if (path === "/api" || path.startsWith("/api/")) {
    return NextResponse.json({ error: "Purchases and account changes are disabled in this preview.", code: "PORTRAIT_REVIEW_ONLY" }, {
      status: 503, headers: { "Cache-Control": "no-store", "X-Robots-Tag": "noindex, nofollow" },
    });
  }
  if (path === "/portrait" || path.startsWith("/_next/") || /\.[a-z0-9]+$/i.test(path)) {
    const response = NextResponse.next();
    response.headers.set("X-Robots-Tag", "noindex, nofollow");
    return response;
  }
  return NextResponse.redirect(new URL("/portrait", request.url));
}

export const config = { matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"] };
