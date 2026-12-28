import { auth, clerkClient } from "@clerk/nextjs/server";
import { api } from "@whirl/backend/convex/_generated/api";
import { ConvexHttpClient } from "convex/browser";

/* Our backend learns who owns an address from Clerk's webhook alone. For
   someone it never heard about, this has Clerk send a new message: any change
   to an account does that, so it notes the time in their private metadata.
   It only ever touches the account of whoever is signed in.
   See docs/fes/cloud/decisions/missed-clerk-events.md. */

const ASK_EVERY_MS = 60_000;

/** Who asked in the last minute, so that asking over and over stops here.
 *  Clerk's own note covers our other servers. */
const askedAt = new Map<string, number>();

export async function POST() {
  const { userId, sessionClaims, getToken } = await auth();
  if (!userId) return answer(401);
  if (askedLately(userId)) return answer(204);
  try {
    /* The same choice of token as Convex's own library for Clerk. */
    const token = await getToken(sessionClaims.aud === "convex" ? {} : { template: "convex" });
    if (token && (await isUnconfirmed(token))) await haveClerkTellUs(userId);
    return answer(204);
  } catch (error) {
    logFailure(error);
    return answer(502);
  }
}

function askedLately(userId: string): boolean {
  const now = Date.now();
  for (const [id, at] of askedAt) if (now - at >= ASK_EVERY_MS) askedAt.delete(id);
  if (askedAt.has(userId)) return true;
  askedAt.set(userId, now);
  return false;
}

async function isUnconfirmed(token: string): Promise<boolean> {
  const convexUrl = process.env.NEXT_PUBLIC_CONVEX_URL;
  if (!convexUrl) throw new Error("NEXT_PUBLIC_CONVEX_URL is not set");
  const me = await new ConvexHttpClient(convexUrl, { auth: token }).query(api.membership.access.me, {});
  return me.signedIn && me.email === null;
}

async function haveClerkTellUs(userId: string) {
  const { users } = await clerkClient();
  const { privateMetadata } = await users.getUser(userId);
  const now = Date.now();
  if (now - Number(privateMetadata.emailAskedAt ?? 0) < ASK_EVERY_MS) return;
  await users.updateUserMetadata(userId, { privateMetadata: { emailAskedAt: now } });
}

const answer = (status: number) => new Response(null, { status, headers: { "Cache-Control": "no-store" } });

/** Only codes: the error itself can quote the person's details. */
function logFailure(error: unknown) {
  const { name, status, errors } = error as Error & { status?: number; errors?: { code: string }[] };
  console.warn("confirm_email_failed", { name, status, code: errors?.[0]?.code });
}
