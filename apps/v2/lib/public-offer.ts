import { ConvexHttpClient } from "convex/browser";
import { ConvexError } from "convex/values";
import { PHASE_PRODUCTION_BUILD } from "next/constants";

import { api } from "@whirl/backend/convex/_generated/api";
import type { AiPlanProvider } from "@whirl/backend/convex/aiPlans/tables";
import type { ModelKeyProvider } from "@whirl/backend/convex/modelKeys/tables";

import { monthlyPlanPrice, type PlanPrices } from "./plan-price";

/* What the public pricing pages may offer. They are static, so the page asks
   the backend as it is built (and rebuilt, see `revalidate` there) instead
   of in the visitor's browser: nothing flashes, and nothing is offered that
   nobody can buy. */

export type PublicOffer = {
  /** Billing is on, so the paid plans can be bought. */
  paidPlans: boolean;
  prices?: PlanPrices;
  /** Free messages per person per day, null when there are none. Undefined
   *  when the backend couldn't be asked. */
  freeMessagesPerDay?: number | null;
  /** The AI plan providers that are on for everyone. Undefined when the
   *  backend couldn't be asked. */
  aiPlans?: AiPlanProvider[];
  /** Whose API keys can be saved. */
  keyProviders?: ModelKeyProvider[];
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
    const prices: PlanPrices = {};
    if (features.billing) {
      try {
        const result = await client.action(api.autumn.listProducts, {});
        if (result.error || !result.data) throw new Error("Pricing is not available.");
        for (const product of result.data.list) {
          if (product.is_add_on || (product.id !== "mini" && product.id !== "turbo" && product.id !== "mega")) continue;
          const price = monthlyPlanPrice(product);
          if (price !== undefined) prices[product.id] = price;
        }
      } catch (error) {
        if (!(error instanceof ConvexError) || error.data?.code !== "BILLING_OFF") throw error;
      }
    }
    return {
      paidPlans: Object.keys(prices).length > 0,
      prices,
      freeMessagesPerDay: features.freeMessagesPerDay,
      aiPlans: features.aiPlans,
      keyProviders: features.keyProviders,
    };
  } catch (error) {
    /* On a live site an error here keeps the last good page up. A build has
       no page to fall back on and must not fail over this. */
    if (process.env.NEXT_PHASE !== PHASE_PRODUCTION_BUILD) throw error;
    console.warn("pricing_offer_unavailable", error);
    return { paidPlans: false };
  }
}
