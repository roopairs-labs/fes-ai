import { ConvexHttpClient } from "convex/browser";

import { api } from "@whirl/backend/convex/_generated/api";

/* What the public pricing pages may offer. They are static, so the page asks
   the backend as it is built (and rebuilt, see `revalidate` there) instead
   of in the visitor's browser: nothing flashes, and nothing is offered that
   nobody can buy. */

export type PublicOffer = {
  /** Billing is on, so the paid plans can be bought. */
  paidPlans: boolean;
  /** Free messages per person per day, null when there are none. Undefined
   *  when the backend couldn't be asked. */
  freeMessagesPerDay?: number | null;
};

const TIMEOUT_MS = 5_000;

const fetchWithTimeout = ((input, init) =>
  fetch(input, {
    ...init,
    signal: AbortSignal.timeout(TIMEOUT_MS),
  })) as typeof fetch;

export async function readPublicOffer(): Promise<PublicOffer> {
  try {
    const url = process.env.NEXT_PUBLIC_CONVEX_URL;
    if (!url) throw new Error("NEXT_PUBLIC_CONVEX_URL is not set");
    const client = new ConvexHttpClient(url, { fetch: fetchWithTimeout });
    const features = await client.query(api.features.get, {});
    return {
      paidPlans: features.billing,
      freeMessagesPerDay: features.freeMessagesPerDay,
    };
  } catch (error) {
    /* A build must not fail over this, and the page is asked for again. */
    console.warn("pricing_offer_unavailable", error);
    return { paidPlans: false };
  }
}
