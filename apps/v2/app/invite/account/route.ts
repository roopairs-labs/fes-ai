import { isClerkAPIResponseError } from "@clerk/nextjs/errors";
import { clerkClient } from "@clerk/nextjs/server";
import { api } from "@whirl/backend/convex/_generated/api";
import { ConvexHttpClient } from "convex/browser";

import type { AccountForm, InvitedAccount } from "@/lib/invited-account";

/* Whoever opens the invite we emailed has shown that they read that inbox, so
   their new account doesn't need a 6-digit code as well. Clerk takes our word
   for the address of an account made here, so the link is checked right before.
   The ticket that signs them in is for that one new account. */

const TICKET_SECONDS = 60;
/** What the person can put right on the form. */
const TYPED = ["password", "first_name", "last_name"];

export async function POST(request: Request) {
  let account: InvitedAccount = null;
  try {
    const { token, ...form } = (await request.json()) as { token: string } & AccountForm;
    account = await makeAccount(token, form);
  } catch (error) {
    logFailure(error);
  }
  return Response.json(account, { headers: { "Cache-Control": "no-store" } });
}

async function makeAccount(token: string, form: AccountForm): Promise<InvitedAccount> {
  const convexUrl = process.env.NEXT_PUBLIC_CONVEX_URL;
  if (!convexUrl) throw new Error("NEXT_PUBLIC_CONVEX_URL is not set");
  const invite = await new ConvexHttpClient(convexUrl).query(api.membership.invites.preview, { token });
  if (invite?.status !== "valid" || !invite.emailProven) return null;

  const { users, signInTokens } = await clerkClient();
  const { password, firstName, lastName } = form;
  let userId: string;
  try {
    const user = await users.createUser({ emailAddress: [invite.email], password, firstName, lastName });
    userId = user.id;
  } catch (error) {
    const refusal = isClerkAPIResponseError(error) ? error.errors[0] : undefined;
    if (refusal?.code === "form_identifier_exists") return { taken: true };
    if (refusal && TYPED.includes(refusal.meta?.paramName ?? "")) {
      return { refused: refusal.longMessage || refusal.message };
    }
    throw error;
  }

  try {
    const { token: ticket } = await signInTokens.createSignInToken({ userId, expiresInSeconds: TICKET_SECONDS });
    return { userId, ticket };
  } catch (error) {
    logFailure(error);
    return { userId, ticket: null };
  }
}

/** Only codes: the error itself can quote the link, the address or the
 *  password. */
function logFailure(error: unknown) {
  const { name, status, errors } = error as Error & { status?: number; errors?: { code: string }[] };
  console.warn("invited_account_failed", { name, status, code: errors?.[0]?.code });
}
