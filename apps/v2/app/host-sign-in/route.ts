import { clerkClient } from "@clerk/nextjs/server";
import { api } from "@whirl/backend/convex/_generated/api";
import type { Id } from "@whirl/backend/convex/_generated/dataModel";
import { ConvexHttpClient } from "convex/browser";

import { keepTicket, MAKE_TICKET_MS, TICKET_SECONDS, type WaitingTicket } from "@/lib/host-app/ticket-cookie";

/* Where a host app sends one of its users, with a pass in a form field so that
   it never sits in an address (docs/fes/cloud/host-app-sign-in.md). Convex
   checks the pass, uses it up and says whose account it is for. Clerk then makes
   a one-time ticket for that account, and the page this redirects to signs in
   with it. proxy.ts leaves this address alone, so nothing logs the request and
   Clerk never sends it elsewhere. */

const FORM = "application/x-www-form-urlencoded";
const MAX_FORM_LENGTH = 8_192;
const PAGE = "/host-sign-in/open";
/** The most Clerk lists at once, and the most Convex takes. */
const MAX_SESSIONS = 500;

export async function POST(request: Request) {
  try {
    const answer = await redeem(request);
    if (answer.status === "off") return new Response(null, { status: 404 });
    if (answer.status !== "accepted") return goTo(`${PAGE}?refused=${answer.status === "refused" ? "yes" : "wait"}`);
    const { userId, app, arrival } = answer;
    const ticket = await makeTicket(userId, arrival);
    if (!ticket) return goTo(`${PAGE}?refused=yes`);
    return goTo(PAGE, keepTicket(request, { ticket, userId, app, arrival } satisfies WaitingTicket));
  } catch (error) {
    logFailure(error);
    return goTo(`${PAGE}?refused=yes`);
  }
}

/** Null when Convex won't have one made, or when Clerk took too long over it. */
async function makeTicket(userId: string, arrival: Id<"hostSessions">): Promise<string | null> {
  const { sessions, signInTokens } = await clerkClient();
  /* Convex keeps the sessions they have now apart from the one the ticket makes. */
  const lists = await Promise.all(
    (["active", "pending"] as const).map((status) => sessions.getSessionList({ userId, status, limit: MAX_SESSIONS })),
  );
  const sessionIds = lists.flatMap(({ data }) => data.map(({ id }) => id)).slice(0, MAX_SESSIONS);
  const start = performance.now();
  if (!(await convex().mutation(api.hostApps.sessions.expectTicket, { arrival, sessionIds }))) return null;
  /* A second factor stays Clerk's to ask for, so this doesn't mention one. */
  const { token } = await signInTokens.createSignInToken({ userId, expiresInSeconds: TICKET_SECONDS });
  return performance.now() - start < MAKE_TICKET_MS ? token : null;
}

function convex(): ConvexHttpClient {
  const url = process.env.NEXT_PUBLIC_CONVEX_URL;
  if (!url) throw new Error("NEXT_PUBLIC_CONVEX_URL is not set");
  return new ConvexHttpClient(url);
}

async function redeem(request: Request) {
  return await convex().mutation(api.hostApps.signIn.redeem, {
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
