/* What a store search never takes out of a person's message by itself: card and
   phone numbers, addresses and dates of birth. People type these in a chat, but
   nobody means to search a store for one. They are cut out before chatTerm.ts
   looks for words it may send, so the assistant can't send one in pieces
   either. Links go too, because their words weren't typed one by one, and so
   does everything from an @ on: an email address, or a name the message box
   filled in, which can be any words. */

/** A number in groups. _ is what may stand between two of them. */
const grouped = ({ raw: [groups] }: TemplateStringsArray) =>
  new RegExp(`(?<!\\d)(?:${groups.replaceAll("_", "[^\\p{L}\\p{N}]{0,3}")})(?!\\d)`, "u");

/** A house number, one to three words, and then one of these. */
const address = ({ raw: [endings] }: TemplateStringsArray) =>
  new RegExp(`(?<!\\d)\\d{1,6}\\s+(?:(?:\\p{L}+\\.?|\\d+(?:st|nd|rd|th))\\s+){1,3}(?:${endings})(?!\\p{L})`, "iu");

/** Refused in a search from chat, whoever typed it. */
export const NEVER_SENT: readonly RegExp[] = [
  // Card numbers.
  grouped`\d{4}_\d{4}_\d{4}_\d{4}`,
  grouped`\d{4}_\d{6}_\d{5}`,
  /\d{17,}/,
  // Phone and social security numbers with their marks.
  /\(?\d{3}\)?[\s.-]\d{3}[\s.-]\d{4}(?!\d)/,
  /(?<!\d)\d{3}-\d{2}-\d{4}(?!\d)/,
  // Addresses. A street elbow is a pipe fitting.
  address`(?:street|st)(?!\s+(?:elbow|ell|tee))|avenue|ave|boulevard|blvd|road|rd|highway|hwy|parkway|pkwy|suite|ste`,
  /(?<!\p{L})p\.?\s?o\.?\s?box\s+\d+/iu,
];

/** These can also be a part number or a size, so they wait for the person. */
const WAITS: readonly RegExp[] = [
  // Social security numbers: 123 45 6789, 123456789.
  grouped`(?!000|666|9)\d{3}(_)(?!00)\d{2}\1(?!0000)\d{4}`,
  // Phone numbers: 5105550142, 510/555/0142. Seven digits are also how
  // Frymaster writes a part number, so those need a word like "call" first.
  grouped`(?:1_)?[2-9]\d{2}_[2-9]\d{2}_\d{4}`,
  /(?<!\p{L})(?:call|text|phone|cell|mobile|tel|fax|my number)(?!\p{L})\D{0,20}\d{3}[\s.-]?\d{4}(?!\d)/iu,
  // Dates of birth.
  /(?<!\d)\d{1,2}[/.-]\d{1,2}[/.-](?:19|20)\d{2}(?!\d)/,
  /(?<!\d)(?:19|20)\d{2}[/.-]\d{1,2}[/.-]\d{1,2}(?!\d)/,
  // 45 Elm Court and 9 Harbor Way, not 3/8 inch drive or 120 volt three way.
  address`(?<!(?:inch|in\.?|mm|direct|belt|chain|gear|square|hex|speed|frequency)\s+)drive|(?<!(?:two|three|four|five|six)\s+)way|dr|lane|ln|court|ct|place|pl|circle|cir|terrace|trail`,
];

const FROM_AN_AT_SIGN = /(?<!\S)\S*@[^]*/;
const LINK = /(?<!\S)\S*(?::\/\/|www\.|\.[a-z]{2,}\/)\S*/i;

const CUTS = [FROM_AN_AT_SIGN, LINK, ...NEVER_SENT, ...WAITS].map(
  (format) => new RegExp(format, `${format.flags}g`),
);

/** Wide enough that the words on either side are never read as one. */
const GAP = "    ";

/** What is left of a message once all of that is cut out. */
export function openText(message: string): string {
  return CUTS.reduce((rest, format) => rest.replace(format, GAP), message);
}
