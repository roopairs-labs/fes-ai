import type { QueryCtx } from "../_generated/server";
import { holdOn } from "../aiPlans/controls";
import type { DirectProvider } from "../inference/directNames";
import { readCustomModel } from "../models";
import { keyAnswers, modelOnSavedKey } from "./answers";
import { findKey } from "./manage";

/** Whose saved key would answer a message sent now. Null when one could but none
 *  is saved or it's turned off, and undefined when no key serves that model here.
 *  It's kept with the message and its reply, so that one that waits or is tried
 *  again is paid for the way it was sent, whichever key is saved or removed
 *  meanwhile (direct.ts). */
export async function ownKeyFor(
  ctx: QueryCtx,
  userId: string,
  slug: string | undefined,
): Promise<DirectProvider | null | undefined> {
  const model = modelOnSavedKey(slug);
  if (!model) return undefined;
  const key = await findKey(ctx, userId, model.provider);
  if (!key || (await holdOn(ctx, userId, key))) return null;
  return keyAnswers(await readCustomModel(ctx.db, slug)) ? model.provider : null;
}
