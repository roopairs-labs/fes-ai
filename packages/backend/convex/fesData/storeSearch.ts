import { isModelNumber } from "../storeSearch/productName";

/* Two tools can price a part: the store search and get_offers. While FES Data
   is on, a repair part named by its number is get_offers's. */

export const STORE_SEARCH_NOTE =
  " Except a repair part named by its part number: look that up with get_offers instead and don't search stores for it.";

const EDGES = /^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu;

/** Whether a message carries a part number, so the store search isn't forced
 *  on it. A part number and a model number look alike, so either one counts:
 *  the model still chooses, from the two tools' descriptions. */
export const namesANumber = (message: string): boolean =>
  message.split(/\s+/).some((word) => isModelNumber(word.replace(EDGES, "")));
