import { clerkMiddleware } from "@clerk/nextjs/server";
import { transformMiddlewareRequest } from "@axiomhq/nextjs";
import { NextResponse } from "next/server";

import { logger } from "@/lib/axiom/server";
import { demoUserId } from "@/lib/demo-mode";

// Next 16 renamed the middleware convention to proxy. Clerk still owns the
// auth handshake; Axiom observes the same request without changing it.
/* Test mode (FES_DEMO_USER_ID set; always off on the production deployment): anyone who lands on
   a page signed out is sent through /try, which signs them in as the shared
   test user. No login screen for testers. */
const DEMO_MODE = demoUserId(process.env) !== null;
const DEMO_SKIP = /^\/(try|sso-callback|api|_next|share|doc|visual|artifact-frame)(\/|$)/;

export default clerkMiddleware(async (auth, request, event) => {
  if (request.nextUrl.pathname !== "/api/axiom") {
    logger.info(...transformMiddlewareRequest(request));
    event.waitUntil(logger.flush());
  }

  if (
    DEMO_MODE &&
    request.method === "GET" &&
    !DEMO_SKIP.test(request.nextUrl.pathname) &&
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

  return NextResponse.next();
});

export const config = {
  matcher: [
    // Skip Next.js internals and all static files, unless found in search params
    "/((?!_next|[^?]*\\.(?:html?|css|js(?!on)|jpe?g|webp|png|gif|svg|ttf|woff2?|ico|csv|docx?|xlsx?|zip|webmanifest)).*)",
    // Always run for API routes
    "/(api|trpc)(.*)",
  ],
};
