import { clerkClient } from "@clerk/nextjs/server";
import { api } from "@whirl/backend/convex/_generated/api";
import { ConvexHttpClient } from "convex/browser";

import { keepTicket, TICKET_SECONDS, type WaitingTicket } from "@/lib/host-app/ticket-cookie";

/* Where a host app sends one of its users, with a pass in a form field so that
   it never sits in an address (docs/fes/cloud/host-app-sign-in.md). Convex
   checks the pass, uses it up and says whose account it is for. Clerk then makes
   a one-time ticket for that account, and the page this redirects to signs in
   with it. proxy.ts leaves this address alone, so nothing logs the request and
   Clerk never sends it elsewhere. */

const FORM = "application/x-www-form-urlencoded";
const MAX_FORM_LENGTH = 8_192;
const PAGE = "/host-sign-in/open";

export async function POST(request: Request) {
  try {
    const answer = await redeem(request);
    if (answer.status === "off") return new Response(null, { status: 404 });
    if (answer.status !== "accepted") return goTo(`${PAGE}?refused=${answer.status === "refused" ? "yes" : "wait"}`);
    const { userId, app, arrival } = answer;
    /* A second factor stays Clerk's to ask for, so this doesn't mention one. */
    const { signInTokens } = await clerkClient();
    const { token: ticket } = await signInTokens.createSignInToken({ userId, expiresInSeconds: TICKET_SECONDS });
    return goTo(PAGE, keepTicket(request, { ticket, userId, app, arrival } satisfies WaitingTicket));
  } catch (error) {
    logFailure(error);
    return goTo(`${PAGE}?refused=yes`);
  }
}

async function redeem(request: Request) {
  const convexUrl = process.env.NEXT_PUBLIC_CONVEX_URL;
  if (!convexUrl) throw new Error("NEXT_PUBLIC_CONVEX_URL is not set");
  return await new ConvexHttpClient(convexUrl).mutation(api.hostApps.signIn.redeem, {
    pass: await readPass(request),
    /* The browser sets this one, and no page can change it. */
    origin: request.headers.get("origin") ?? "",
  });
}

/** Empty when there is none. Convex then refuses it like any other. */
async function readPass(request: Request): Promise<string> {
  if (request.headers.get("content-type")?.split(";")[0] !== FORM) return "";
  if (Number(request.headers.get("content-length") ?? 0) > MAX_FORM_LENGTH) return "";
  const form = await request.text();
  return form.length > MAX_FORM_LENGTH ? "" : (new URLSearchParams(form).get("pass") ?? "");
}

/** 303 turns the post into a plain visit, so going back or reloading never sends
 *  the pass again. */
function goTo(address: string, cookie?: string): Response {
  return new Response(null, {
    status: 303,
    headers: { Location: address, "Cache-Control": "no-store", ...(cookie ? { "Set-Cookie": cookie } : {}) },
  });
}

/** Only codes: the error itself can quote the pass or the account. */
function logFailure(error: unknown) {
  const { name, status, errors } = error as Error & { status?: number; errors?: { code: string }[] };
  console.warn("host_sign_in_failed", { name, status, code: errors?.[0]?.code });
}
