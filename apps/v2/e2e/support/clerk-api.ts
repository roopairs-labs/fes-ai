import { answerClerk } from "./clerk";
import { changePrivateMetadata, idOf, privateMetadataOf } from "./people";

/* Clerk's API as our own server uses it. When someone new opens an invite we
   emailed, the server makes their account here and asks for a ticket that
   signs them in to it (app/invite/account/route.ts). For someone our backend
   never heard about, it changes their account so that Clerk sends its webhook
   (app/api/confirm-email/route.ts). */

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
      return json({ object: "sign_in_token", user_id: asked.user_id, token: `ticket-for-${asked.user_id}` });
    default:
      return noStandIn();
  }
}

const noStandIn = () => json({ errors: [{ code: "no_stand_in", message: "No stand-in for this." }] }, 404);

/** Not Response.json: that adds a charset to the type, and Clerk's library
 *  then reads the answer as plain text. */
const json = (body: object, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
