import { directModelFor, type DirectModel } from "../inference/directNames";
import { isKeyProviderOn } from "./switches";

/* The rule for what a saved key answers. A reply (direct.ts), a message as it's
   sent (sentOn.ts) and the model menu (menu.ts) all read it, so the menu marks
   exactly what would run on that key. */

/** The maker's model a saved key is asked for instead of OpenRouter. Null when
 *  keys don't serve it here. */
export function modelOnSavedKey(slug: string | undefined): DirectModel | null {
  const model = slug ? directModelFor(slug) : null;
  return model && isKeyProviderOn(model.provider) ? model : null;
}

/** A saved key answers a model the catalog still lists, unless it paints. */
export const keyAnswers = (listed: { capabilities: { imageOutput: boolean } } | null) =>
  listed !== null && !listed.capabilities.imageOutput;
