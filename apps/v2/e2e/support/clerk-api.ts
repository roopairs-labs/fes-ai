import { randomUUID } from "node:crypto";

import { answerClerk } from "./clerk";
import { changePrivateMetadata, idOf, privateMetadataOf } from "./people";

/* Clerk's API as our own server uses it. When someone new opens an invite we
   emailed, the server makes their account here and asks for a ticket that
   signs them in to it (app/invite/account/route.ts). For someone our backend
   never heard about, it changes their account so that Clerk sends its webhook
   (app/api/confirm-email/route.ts). */

/** The tickets nobody has used yet. Like Clerk, it takes each one once and in
 *  time. */
const tickets = new Map<string, { userId: string; expiresAt: number }>();

function makeTicket(userId: string, seconds: number): string {
  const ticket = `ticket-${randomUUID()}-for-${userId}`;
  tickets.set(ticket, { userId, expiresAt: Date.now() + seconds * 1000 });
  return ticket;
}

/** Whose ticket it is, or null when it's no good. */
export function useTicket(ticket: string): string | null {
  const found = tickets.get(ticket);
  tickets.delete(ticket);
  return found && found.expiresAt > Date.now() ? found.userId : null;
}

export async function answerClerkApi(request: Request): Promise<Response> {
  const { pathname } = new URL(request.url);
  if (pathname === "/v1/jwks") return answerClerk(new Request(new URL("/.well-known/jwks.json", request.url)));

  const [, id, part] = /^\/v1\/users\/([^/]+)(\/metadata)?$/.exec(pathname) ?? [];
  if (id && privateMetadataOf(id)) {
    if (part) await changePrivateMetadata(id, (await request.json()).private_metadata);
    return json({ object: "user", id, private_metadata: privateMetadataOf(id) });
  }

  if (request.method !== "POST") return noStandIn();
  const asked = await request.json();
  switch (pathname) {
    case "/v1/users":
      return json({ object: "user", id: idOf(asked.email_address[0]) });
    case "/v1/sign_in_tokens":
      return json({ object: "sign_in_token", user_id: asked.user_id, token: makeTicket(asked.user_id, asked.expires_in_seconds) });
    default:
      return noStandIn();
  }
}

const noStandIn = () => json({ errors: [{ code: "no_stand_in", message: "No stand-in for this." }] }, 404);

/** Not Response.json: that adds a charset to the type, and Clerk's library
 *  then reads the answer as plain text. */
const json = (body: object, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
