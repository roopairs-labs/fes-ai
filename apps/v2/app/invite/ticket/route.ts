import { clerkClient } from "@clerk/nextjs/server";
import { api } from "@whirl/backend/convex/_generated/api";
import { ConvexHttpClient } from "convex/browser";

import { SITE_URL } from "@/lib/site";

/* Whoever opens the invite we emailed has shown that they read that inbox, so
   their new account doesn't need a 6-digit code as well. Clerk calls that proof
   a ticket and only gives one out with an invitation of its own, so this makes
   one that is never sent. It runs when Create account is pressed and not when
   the page opens, because mail scanners open links too. Without a ticket the
   form asks for the code. */

export async function POST(request: Request) {
  const body = (await request.json().catch(() => null)) as { token?: unknown } | null;
  let ticket: string | null = null;
  try {
    if (typeof body?.token === "string") ticket = await ticketFor(body.token);
  } catch (error) {
    /* Not the error itself, which can quote the address or the link. */
    const { message, status, errors } = error as Error & {
      status?: number;
      errors?: { code: string }[];
    };
    console.warn("invite_ticket_unavailable", { message, status, code: errors?.[0]?.code });
  }
  return Response.json({ ticket }, { headers: { "Cache-Control": "no-store" } });
}

async function ticketFor(token: string): Promise<string | null> {
  const convexUrl = process.env.NEXT_PUBLIC_CONVEX_URL;
  if (!convexUrl) throw new Error("NEXT_PUBLIC_CONVEX_URL is not set");
  const invite = await new ConvexHttpClient(convexUrl).query(api.membership.invites.preview, { token });
  if (invite?.status !== "valid" || !invite.emailProven) return null;

  const clerk = await clerkClient();
  /* A ticket would sign someone who has an account in without their password. */
  if ((await clerk.users.getCount({ emailAddress: [invite.email] })) !== 0) return null;

  const { url } = await clerk.invitations.createInvitation({
    emailAddress: invite.email,
    notify: false,
    ignoreExisting: true,
    expiresInDays: 1,
    redirectUrl: SITE_URL,
  });
  if (!url) throw new Error("Clerk's invitation came with no link");

  /* Clerk adds the ticket to the address it sends people on to. Reading it here
     keeps it out of the browser's address bar and history. */
  const answer = await fetch(url, { redirect: "manual", cache: "no-store" });
  const next = new URL(answer.headers.get("location") ?? "", url).searchParams;
  const ticket = next.get("__clerk_ticket");
  if (!ticket || (next.get("__clerk_status") ?? "sign_up") !== "sign_up") {
    throw new Error("Clerk's link led to no ticket for a new account");
  }
  return ticket;
}
