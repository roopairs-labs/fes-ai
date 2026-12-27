import { ownLines } from "../inference/webLinks";
import { MAX_WORDS } from "./chatTerm";
import { openText } from "./privateText";
import { productAtStart } from "./productName";

/* Whether a message asks to find, price or buy a product it names, and the
   words that name it. A reply that never searched the stores ends with those
   words in a search box (claim.ts `offer`), where the person can change them.
   When this can't tell, it says nothing: the assistant can still search by
   itself. */

/** What is asked for, up to the end of the sentence. A match doesn't use it up,
 *  so a second ask in the same sentence is found too. */
const NAME = String.raw`(?=(?<name>(?:[^.?!;:\n]|\.(?=\S)){2,200}))`;
/** Something on screen or in the kitchen already: "the drain on my dishwasher".
 *  "The gasket for a True T-49" is a name like any other. */
const KNOWN = String.raw`(?!(?:me|us|my|our|your|his|her|their|this|that|these|those)\b|the\b(?!\s+(?:right|best|cheapest|correct)\b|[^.?!;:\n]{1,60}?\sfor\s+(?:an?|my|our)\b))`;
/** Paying somebody for the work isn't the price of a product. */
const LABOR = String.raw`(?![^.?!;:\n]*\b(?:to\s+(?:replace|repair|fix|install|clean|service|run|operate)|(?:replac|repair|fix|install|clean|servic|chang)ing|installed|repaired|serviced|labor)\b)`;

const START = String.raw`(?:(?:^|[.,;:!?\n])\s*|\b(?:and|then|also|but|so|please|hi|hey|hello|ok|okay|thanks)\s+)`;
const REQUEST = String.raw`(?:${START}|\b(?:can|could|will)\s+(?:you|u|i|we)\s+|\b(?:want|like|love|need|trying|looking|hoping|place|online|site|way)\s+to\s+|\bhelp\s+(?:me|us)\s+|\bcan(?:'t|not)\s+)(?:(?:please|also|just|really|still|now)\s+)?`;
const I_CAN = String.raw`(?:(?:can|could|do|would)\s+(?:i|we|you)|(?:i|we)\s+(?:can|could)|to)\s+`;
const FOR_ME = String.raw`\s+(?:(?:me|us)\s+)?`;

const ASKS = [
  // Find
  String.raw`(?:${REQUEST}|\b(?:where|how)\s+${I_CAN})(?:find|locate|source|track\s+down|(?:look|search|shop)\s+for|show)${FOR_ME}${KNOWN}${NAME}`,
  String.raw`(?:${REQUEST}|\bwhere\s+${I_CAN})(?:get|pick\s+up)${FOR_ME}(?![^.?!;:\n]{1,60}?\sto\s)${KNOWN}${NAME}`,
  String.raw`\b(?:(?:looking|searching|shopping|hunting|market)\s+for|(?:help|trouble)\s+(?:finding|buying|ordering))\s+${KNOWN}${NAME}`,
  String.raw`\b(?:search|check|look|shop)\s+(?:(?:on|at|in|the|stores?|online|home\s+depot|lowe'?s|amazon|and|or|for\s+me)[\s,]+){1,12}for\s+${KNOWN}${NAME}`,
  String.raw`${START}(?:(?:i|we)\s+)?(?:(?:really|just|also|still|now)\s+)?(?:need|want|could\s+use)\s+${KNOWN}${NAME}`,
  // Buy
  String.raw`(?:${REQUEST}|\b(?:where|how)\s+${I_CAN})(?:buy|purchase|order|price(?:\s+out)?)${FOR_ME}${KNOWN}${NAME}`,
  // Price
  String.raw`\bhow\s+much\s+(?:(?:is|are|for|does|do|would|will|should)\s+|(?=an?\s))${KNOWN}${LABOR}${NAME}`,
  String.raw`\bhow\s+much\b[^.?!;:\n]{0,40}?\b(?:pay|spend|cost|it)\s+for\s+${KNOWN}${LABOR}${NAME}`,
  String.raw`\bwhat\s+(?:does|do|would)\s+(?=[^.?!;:\n]{2,120}?\s(?:cost|go\s+for|sell\s+for)\b)${KNOWN}${LABOR}${NAME}`,
  String.raw`(?<!\blabor\s)\b(?:prices?(?:\s+check)?|pricing|costs?|deals?)\s+(?:of|on|for)\s+${KNOWN}${LABOR}${NAME}`,
  String.raw`^\s*(?<name>[^.?!;:\n]{2,80}?)\s+(?:prices?|pricing|cost)\s*\??\s*$`,
].map((ask) => new RegExp(ask, "giu"));

/** A search box has no place under "leave the building now". */
const EMERGENCY =
  /\b(?:smell(?:s|ed|ing)?|smok(?:e(?!\s+(?:detector|alarm))|es|ing)|fire(?![\s-]+(?:extinguisher|suppression|blanket|alarm|rated|inspect|marshal))|flames?(?!\s+(?:sens|rod))|spark(?:s|ed|ing)|(?<!wood[\s-])burn(?:s|ed|ing|t)(?!\s+(?:out|up))|hiss(?:es|ing)?|ammonia|carbon\s+monoxide|alarm\s+(?:is|keeps|went)|gas\s+leak(?:s|ing)?|leaking\s+(?:gas|propane|refrigerant)|shock(?:ed)?|electrocuted|bleeding|hurt|injured|cut\s+(?:his|her|my|their)|choking|chest\s+pain|passed\s+out|dizzy|911)\b/iu;
const WRITING = /\b(?:write|draft|compose|rewrite|translate|summarize)\b/iu;
/** Sellers near a place are companies, and FES Directory has those. */
const NEAR_A_PLACE = /\b(?:near(?:by|est)?|close(?:st)?\s+to|around\s+here|local(?:ly)?)\b/iu;

/** "A gasket for one of our fryers" hasn't said which. */
const NOT_SETTLED = /\bone\s+of\b/iu;

const FITS = /\b(?:(?:that|which)\s+)?(?:(?:will|would|can|to)\s+)?(?:fits?|works?\s+(?:with|on|in)|goes?\s+(?:on|in|with)|compatible\s+with)\b/giu;
const INSTEAD_OF =
  /^(?:(?:an?|the|some|new)\s+)*(?:replacements?|spares?|substitutes?)\s+for\s+(?:(?:my|our|the|an?)\s+)?(?:(?:old|broken|bad|torn|worn|cracked|faulty|dead)\s+)*/iu;

/** "A thermostat, a knob and a technician" gives the thermostat and the knob.
 *  A long list stops where one search would get too long. */
function productsIn(asked: string): string | null {
  const [first, ...more] = asked.replace(FITS, " for ").replace(INSTEAD_OF, "").split(/(\s*,\s*|\s+(?:and|or|&)\s+)/iu);
  let products = productAtStart(first);
  for (let at = 0; products && at < more.length; at += 2) {
    const next = productAtStart(more[at + 1]);
    const longer = products + more[at] + next;
    if (!next || longer.split(/\s+/).length > MAX_WORDS) break;
    products = longer;
  }
  return products && products.replace(/^(?:an?|the|some)\s+/iu, "").replace(/[\s.,]+$/u, "");
}

/** Nobody types an ask longer than this. */
const MAX_MESSAGE = 4_000;

/** The product a message asks to find, price or buy, in its own words, or null. */
export function productAskedFor(message: string): string | null {
  // What openText cut out leaves a gap, and nothing is named across one.
  const text = openText(ownLines(message)).replace(/\s{3,}|\s*\n\s*/g, "\n").replaceAll("\u2019", "'");
  if (text.length > MAX_MESSAGE || EMERGENCY.test(text) || WRITING.test(text)) return null;
  for (const ask of ASKS) {
    for (const { groups } of text.matchAll(ask)) {
      const asked = groups!.name;
      if (NEAR_A_PLACE.test(asked) || NOT_SETTLED.test(asked)) continue;
      const products = productsIn(asked);
      if (products) return products;
    }
  }
  return null;
}
