import { idOf } from "./people";

/* Clerk's API as our own server uses it. When someone new opens an invite we
   emailed, the server makes their account here and asks for a ticket that
   signs them in to it (app/invite/account/route.ts). */

export async function answerClerkApi(request: Request): Promise<Response> {
  const asked = await request.json();
  switch (new URL(request.url).pathname) {
    case "/v1/users":
      return json({ object: "user", id: idOf(asked.email_address[0]) });
    case "/v1/sign_in_tokens":
      return json({ object: "sign_in_token", user_id: asked.user_id, token: `ticket-for-${asked.user_id}` });
    default:
      return json({ errors: [{ code: "no_stand_in", message: "No stand-in for this." }] }, 404);
  }
}

/** Not Response.json: that adds a charset to the type, and Clerk's library
 *  then reads the answer as plain text. */
const json = (body: object, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
