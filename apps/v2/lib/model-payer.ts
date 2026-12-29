import type { KeyState } from "@whirl/backend/convex/modelKeys/menu";

import { FREE_MODEL_KEY, type OwnSource } from "@/lib/models";

/* Who pays for a reply from a catalog model, as far as the menu can truthfully
   say. A plan's models aren't asked about: their group names the plan. */

export type Payer = "key" | "credits" | "free";

/** The model Platinum includes. The server's PLATINUM_FREE_MODEL_KEY, which a
 *  test holds this to (model-payer.test.ts). */
export const PLATINUM_INCLUDED_MODEL = "Basic";

export type PayerFacts = {
  state: KeyState;
  /** This deployment sells anything at all. */
  billing: boolean;
  /** null while their plan with us is unknown. */
  isPaid: boolean | null;
  /** The model Platinum doesn't charge for, for someone on Platinum. */
  includedModel: string | null;
  /** The one model the free tier runs, while they're on it. */
  freeModel: string | null;
};

export function payerOf(
  { key, own }: { key: string; own?: OwnSource },
  { state, billing, isPaid, includedModel, freeModel }: PayerFacts,
): Payer | null {
  if (own) return own.kind === "key" ? "key" : null;
  if (!state.controls) return null;
  if (state.onOpenRouterKey) return "key";
  if (!state.sharedKey) return null;
  /* The free tier costs nothing, with or without billing. A model named "Free"
     already says so. */
  if (freeModel) return key === freeModel && key !== FREE_MODEL_KEY ? "free" : null;
  return billing && isPaid === true && key !== includedModel ? "credits" : null;
}
