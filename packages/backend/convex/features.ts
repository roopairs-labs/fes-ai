import { query as publicQuery } from "./_generated/server";
import { plansOnForEveryone } from "./aiPlans/switches";
import { readFreeTierConfig } from "./freeTier/policy";
import { readCapabilityGates } from "./inference/capabilityGates";
import { inviteEmailReady } from "./membership/invites";
import { providersOn } from "./modelKeys/switches";
import { isSupermemoryConfigured } from "./supermemory";

/* The optional services this deployment has configured, so the web app can
   hide the controls it can't honor instead of letting them fail. Whirl only
   needs Convex and Clerk; each user brings their own OpenRouter key
   (modelKeys/), with OPENROUTER_API_KEY as an optional shared fallback.
   Billing, web search and long-term memory each switch on with their keys.

   What's on and one number, never the keys. It reads nothing from the
   database, so it costs nothing and answers the same for everyone. */
export const get = publicQuery({
  args: {},
  handler: async () => ({
    billing: Boolean(process.env.AUTUMN_SECRET_KEY),
    search: Boolean(process.env.EXA_API_KEY),
    memory: isSupermemoryConfigured(),
    inviteEmail: inviteEmailReady(),
    /* The AI plan providers that are on for everyone: names only, and nothing
       about who connected one. */
    aiPlans: plansOnForEveryone(),
    /* Whose API keys can be saved here: OpenRouter's, and those FES_OWN_KEYS
       names. */
    keyProviders: providersOn(),
    /* Which capabilities ask for a paid plan when billing is on. */
    planGates: readCapabilityGates(),
    /* What the pricing pages may promise: free messages per person per day,
       or null when there are none (no shared model key, or a limit of 0). */
    freeMessagesPerDay:
      (process.env.OPENROUTER_API_KEY && readFreeTierConfig().dailyLimit) ||
      null,
  }),
});
