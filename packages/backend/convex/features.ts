import { query as publicQuery } from "./_generated/server";
import { inviteEmailReady } from "./membership/invites";
import { isSupermemoryConfigured } from "./supermemory";

/* The optional services this deployment has configured, so the web app can
   hide the controls it can't honor instead of letting them fail. Whirl only
   needs Convex and Clerk; each user brings their own OpenRouter key
   (modelKeys/), with OPENROUTER_API_KEY as an optional shared fallback.
   Billing, web search and long-term memory each switch on with their keys.

   Booleans only, never the keys. It reads nothing from the database, so it
   costs nothing and answers the same for everyone. */
export const get = publicQuery({
  args: {},
  handler: async () => ({
    billing: Boolean(process.env.AUTUMN_SECRET_KEY),
    search: Boolean(process.env.EXA_API_KEY),
    memory: isSupermemoryConfigured(),
    inviteEmail: inviteEmailReady(),
  }),
});
