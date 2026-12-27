import { idOf } from "./people";

/* Clerk's API as our own server uses it. When someone new opens an invite we
   emailed, the server makes their account here and asks for a ticket that
   signs them in to it (app/invite/account/route.ts). */

const TICKET = "ticket-for-";

export async function answerClerkApi(request: Request): Promise<Response> {
  const asked = await request.json();
  switch (new URL(request.url).pathname) {
    case "/v1/users":
      return Response.json({ object: "user", id: idOf(asked.email_address[0]) });
    case "/v1/sign_in_tokens":
      return Response.json({ object: "sign_in_token", user_id: asked.user_id, token: TICKET + asked.user_id });
    default:
      return Response.json({ errors: [{ code: "no_stand_in", message: "No stand-in for this." }] }, { status: 404 });
  }
}
