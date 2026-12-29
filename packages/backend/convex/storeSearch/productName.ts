import { BRAND_RESOURCES } from "../builtinSkills/brandResources";
import { DESCRIPTIONS, spellings, THINGS } from "./tradeWords";

/* Where the name of a product ends in what a person wrote, and whether it
   names one at all. A name counts by its last word: a "fryer thermostat" is
   something to buy, and a "fryer technician" or a "fryer manual" isn't. */

const listed = (words: string): ReadonlySet<string> => new Set(words.trim().split(/\s+/));

/** Products a kitchen buys that aren't on the trade list. */
const MORE_THINGS = listed(`
  walk-in reach-in combi salamander proofer rotisserie juicer opener cutter knife knives shelves shelving
  gauge arm wand auger agitator thermistor keypad touchpad display module overlay beater attachment
  sharpener stopper flange grommet grate stone bowl pot wok whisk ladle spatula tongs scoop utensil
  container bottle jug cup dolly cart mat mop bucket broom squeegee apron mitt sign camera detector alarm
  extinguisher chair stool booth degreaser detergent sanitizer soap chemical refill generator dehumidifier
`);
/** On the trade list, but not products. */
const NOT_THINGS = listed(
  "part limit heating cooling walk reach undercounter countertop condensing rooftop exhaust ice water air beverage coffee",
);
/** Products only with a word before them: "an ice machine", not "a machine". */
const TOO_VAGUE = listed("kit set pack pair assembly unit machine maker tool paper plate board control cleaner table station");
/** End like a product and aren't one. */
const NOT_FOR_SALE =
  /\b(?:(?:data|rating|name|serial|spec) ?(?:plate|tag)|(?:temp|temperature|price|pressure|voltage|operating|normal|safe) range|(?:hood|duct|exhaust|vent|grease trap|house|kitchen) cleaner|(?:gas|fire|police) station)s?$/;

const FILLER = listed(
  "a an the my our some any another new used good great best better cheap cheaper cheapest nice decent right correct same quality",
);
const NUMBERED = listed("number no part model item sku");
const BRANDS = new Set(BRAND_RESOURCES.map(({ brand }) => brand.toLowerCase()));

/** Words that can't be in a name, so it ends before them. */
const ENDS = listed(`
  to that which who whose so because since if when while before after until unless but please pls thanks vs versus
  online today tomorrow tonight now asap immediately anywhere somewhere again near nearby around by at in through
  under below over less than is are was were has have had can could will would should may might do does did don't
  i we you it they there here then what where how why off out up down into onto about per via using also only
  cost costs run go sell worth within without comparing choosing
`);
/** Words a name can go on after: "a gasket for a True T-49 with a magnet". */
const LINKS = listed("for with on from");

const plain = (word: string) => word.toLowerCase().replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");
const has = (words: ReadonlySet<string>, word: string) => spellings(word).some((spelling) => words.has(spelling));
const hasDigit = (word: string) => /\p{N}/u.test(word);
const isCapitalized = (word: string) => /^\p{Lu}/u.test(word);

/** VC4GD, T-49F or 00-719321. Not 24, 120V or a ZIP code. */
export function isModelNumber(word: string): boolean {
  const atoms = word.match(/\p{L}+|\p{N}+/gu) ?? [];
  if (!atoms.some(hasDigit)) return false;
  if (atoms.every(hasDigit)) return /^\d{6,}$|^\d{2,4}(?:-\d{2,})+$/.test(word);
  const isSize = /^\p{N}/u.test(word) && atoms.every((atom) => hasDigit(atom) || DESCRIPTIONS.has(atom));
  return word.length > 2 && !isSize;
}

function namesProduct(name: readonly string[]): boolean {
  const words = name.map(plain);
  // Sizes and model numbers can come last: "casters 4 in", "True T-49".
  const last = words.findLastIndex((word, at) => !hasDigit(word) && !(hasDigit(words[at - 1] ?? "") && DESCRIPTIONS.has(word)));
  const word = words[last] ?? "";
  const kind = word.split("-").at(-1)!;
  const before = words.slice(0, Math.max(last, 0));

  if (NOT_FOR_SALE.test(words.slice(0, last + 1).join(" "))) return false;
  if (words.slice(last + 1).some(isModelNumber)) {
    // Anything can have a number, like an invoice, so the word before it has to be a make.
    if (!word || BRANDS.has(word) || NUMBERED.has(word) || isCapitalized(name[last])) return true;
  }
  if (has(TOO_VAGUE, word)) return before.some((other) => !FILLER.has(other) && !DESCRIPTIONS.has(other));
  return !has(NOT_THINGS, word) && (has(THINGS, kind) || has(MORE_THINGS, word));
}

/** "Vulcan" or "my Blodgett": the make of what a part is for. */
function namesMake(name: readonly string[]): boolean {
  const words = name.filter((word) => !FILLER.has(plain(word)) && !hasDigit(word));
  if (BRANDS.has(plain(words.join(" ")))) return true;
  return words.length > 0 && FILLER.has(plain(name[0])) && words.every(isCapitalized);
}

function endOfName(words: readonly string[]): number {
  const end = words.findIndex((word, at) => {
    const [before = "", after = ""] = [words[at - 1], words[at + 1]];
    // 24 in and 24 by 36 are sizes, and a walk in cooler is one thing.
    if (/^(?:in|by)$/i.test(word) && /^[\d./-]+$|^(?:walk|reach|roll|drop)$/i.test(before)) return false;
    if (/^of$/i.test(word)) return !/^(?:kit|set|pack|pair|box|case|roll|bag|gallon|jug|bottle|couple|dozen)s?$/i.test(before);
    if (/^right$/i.test(word)) return /^(?:now|away)\b/i.test(after);
    return ENDS.has(plain(word)) || /^(?:i|it|that|there|they|we|what|you)'/i.test(word);
  });
  return end < 0 ? words.length : end;
}

/** The product at the start of a text, with what it is for: "door gasket for my
 *  True T-49" from "door gasket for my True T-49 in Dallas". Null when it
 *  starts with something else. */
export function productAtStart(text: string): string | null {
  const words = text.trim().split(/\s+/);
  const parts: string[][] = [[]];
  for (const word of words.slice(0, endOfName(words))) {
    // A dash or an emoji is no part of a name either.
    if (LINKS.has(word.toLowerCase()) || !plain(word)) parts.push([word]);
    else parts.at(-1)!.push(word);
  }
  const [product, ...uses] = parts;
  if (!namesProduct(product)) return null;
  const firstUnknown = uses.findIndex(([, ...name]) => !namesProduct(name) && !namesMake(name));
  return [product, ...uses.slice(0, firstUnknown < 0 ? uses.length : firstUnknown)].flat().join(" ");
}
