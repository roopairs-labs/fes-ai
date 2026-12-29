import { isModelNumber } from "../storeSearch/productName";

/* Two tools can price a part: the store search and get_offers. While FES Data
   is on, a repair part named by its number is asked of get_offers first, and the
   stores only when that has nothing to offer: nobody should hit a dead end over
   a part a store has. */

export const STORE_SEARCH_NOTE =
  " For a repair part named by its part number, call get_offers first. Search stores for it only when get_offers has nothing or no offer, and then with that exact part number. What the stores list is not a FES Data offer and doesn't confirm that the part fits.";

const EDGES = /^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu;

/** Whether a message carries a part number, so the store search isn't forced
 *  on it. A part number and a model number look alike, so either one counts:
 *  the model still chooses, from the two tools' descriptions. */
export const namesANumber = (message: string): boolean =>
  message.split(/\s+/).some((word) => isModelNumber(word.replace(EDGES, "")));
