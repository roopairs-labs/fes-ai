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

/** A house number, like 221 or 221B, one to five words, and then one of these.
 *  A word like "for" rules it out: "2 knobs for Main Street" isn't an address. */
const address = ({ raw: [endings] }: TemplateStringsArray) => {
  const word = "(?!(?:for|at|on|in|to|from|with|and|by)\\s)(?:\\p{L}+\\.?|\\d+(?:st|nd|rd|th))";
  return new RegExp(`(?<!\\d)\\d{1,6}(?:-?[a-d])?\\s+(?:${word}\\s+){1,5}(?:${endings})(?!\\p{L})`, "iu");
};

const MONTH =
  "(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\\.?";
const DAY = "\\d{1,2}(?:st|nd|rd|th)?";
/** January 2, 1980 or 2 Jan 1980. */
const WRITTEN_DATE = new RegExp(
  `(?<![\\p{L}\\d])(?:${MONTH}\\s+${DAY}|${DAY}\\s+${MONTH}),?\\s+(?:19|20)\\d{2}(?!\\d)`,
  "iu",
);

/** Refused in a search from chat, whoever typed it. */
export const NEVER_SENT: readonly RegExp[] = [
  // Card numbers.
  grouped`\d{4}_\d{4}_\d{4}_\d{4}`,
  grouped`\d{4}_\d{6}_\d{5}`,
  /\d{17,}/,
  // Phone and social security numbers with their marks.
  /(?<!\d)\(?\d{3}\)?[\s.-]\d{3}[\s.-]\d{4}(?!\d)/,
  /(?<!\d)\d{3}-\d{2}-\d{4}(?!\d)/,
  // Addresses. A street elbow is a pipe fitting.
  address`(?:street|st)(?!\s+(?:elbow|ell|tee))|avenue|ave|boulevard|blvd|road|rd|highway|hwy|parkway|pkwy|suite|ste`,
  /(?<!\p{L})p\.?\s?o\.?\s?box\s+\d+/iu,
];

/** These can also be a part number or a size, so they wait for the person. */
const WAITS: readonly RegExp[] = [
  // Social security numbers: 123 45 6789, 123456789.
  grouped`(?!000|666|9)\d{3}(_)(?!00)\d{2}\1(?!0000)\d{4}`,
  // Phone numbers: 5105550142, 510/555/0142. From abroad: +44 20 7946 0958,
  // 0044 20 7946 0958, 020 7946 0958.
  grouped`(?:1_)?[2-9]\d{2}_[2-9]\d{2}_\d{4}`,
  grouped`(?:\+|00(?=[1-9]))(?:_\d){8,15}`,
  grouped`(?<!\d\W)0(?:_\d){9,10}`,
  // Without the area code: 555-0142. Frymaster writes its part numbers like
  // that, most of them starting with 8, so those need a word like "call" first.
  /(?<![\d-])[2-79]\d{2}[.\-\u2013]\d{4}(?![\d-])/,
  /(?<!\p{L})(?:call|text|phone|cell|mobile|tel|fax|my number)(?!\p{L})\D{0,20}\d{3}[\s.-]?\d{4}(?!\d)/iu,
  // Dates of birth: 01/02/1980, 1980-01-02 or in words.
  /(?<!\d)\d{1,2}[/.-]\d{1,2}[/.-](?:19|20)\d{2}(?!\d)/,
  /(?<!\d)(?:19|20)\d{2}[/.-]\d{1,2}[/.-]\d{1,2}(?!\d)/,
  WRITTEN_DATE,
  // 45 Elm Court and 9 Harbor Way, not 3/8 inch drive or 120 volt three way.
  address`(?<!(?:inch|in\.?|mm|direct|belt|chain|gear|square|hex|speed|frequency)\s+)drive|(?<!(?:two|three|four|five|six)\s+)way|dr|lane|ln|court|ct|place|pl|plaza|circle|cir|loop|terrace|trail`,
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
