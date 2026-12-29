import { clerkMiddleware } from "@clerk/nextjs/server";
import { transformMiddlewareRequest } from "@axiomhq/nextjs";
import { NextResponse } from "next/server";

import { logger } from "@/lib/axiom/server";
import { demoUserId, skipsDemoSignIn } from "@/lib/demo-mode";
import { PAYING_FOR_AI_PATH } from "@/lib/paying-for-ai";
import { readOwnWaysToPay } from "@/lib/public-offer";

// Next 16 renamed the middleware convention to proxy. Clerk still owns the
// auth handshake; Axiom observes the same request without changing it.
/* Test mode (FES_DEMO_USER_ID set; always off on the production deployment): anyone who lands on
   a page signed out is sent through /try, which signs them in as the shared
   test user. No login screen for testers. */
const DEMO_MODE = demoUserId(process.env) !== null;

/** The page about paying for AI isn't there while no plan is on for everyone.
 *  False when that can't be asked: the page then says what went wrong. */
async function isHidden(pathname: string): Promise<boolean> {
  if (pathname !== PAYING_FOR_AI_PATH) return false;
  const own = await readOwnWaysToPay().catch(() => null);
  return own !== null && !own.aiPlans.length;
}

export default clerkMiddleware(async (auth, request, event) => {
  if (request.nextUrl.pathname !== "/api/axiom") {
    logger.info(...transformMiddlewareRequest(request));
    event.waitUntil(logger.flush());
  }

  if (
    DEMO_MODE &&
    request.method === "GET" &&
    !skipsDemoSignIn(request.nextUrl.pathname) &&
    request.headers.get("accept")?.includes("text/html")
  ) {
    const { userId } = await auth();
    if (!userId) {
      const host =
        request.headers.get("x-forwarded-host") ?? request.headers.get("host");
      const proto = host?.startsWith("localhost")
        ? "http"
        : (request.headers.get("x-forwarded-proto") ?? "https");
      const base = host ? `${proto}://${host}` : request.nextUrl.origin;
      return NextResponse.redirect(new URL("/try", base));
    }
  }

  /* Sent on to an address the app doesn't have, so it is answered like any
     other one. `notFound()` in the page is drawn by the browser, which leaves
     someone in dark mode a light screen. */
  if (await isHidden(request.nextUrl.pathname)) {
    return NextResponse.rewrite(new URL("/_no-page", request.url));
  }

  return NextResponse.next();
});

export const config = {
  matcher: [
    // Skip Next.js internals and all static files, unless found in search params.
    // Skip the two frame documents too: they need no sign-in, and Clerk sends a
    // stale session to its own site, where a frame may not go (lib/frame-policy.ts).
    // And skip where host apps post a sign-in pass: Clerk would send that post on
    // to its own site too (app/host-sign-in/route.ts).
    "/((?!_next|artifact-frame$|mermaid-frame$|host-sign-in$|[^?]*\\.(?:html?|css|js(?!on)|jpe?g|webp|png|gif|svg|ttf|woff2?|ico|csv|docx?|xlsx?|zip|webmanifest)).*)",
    // Always run for API routes
    "/(api|trpc)(.*)",
  ],
};
