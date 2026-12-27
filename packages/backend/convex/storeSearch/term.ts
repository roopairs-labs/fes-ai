/* The rule every store search follows, whoever wrote the words. The browser
   checks it before sending and the server checks it again, so both read it
   from here. Free of imports: safe in the browser and in Convex. */

export const MAX_TERM = 120;

export type TermCheck = { ok: true; term: string } | { ok: false; message: string };

const LINK_OR_EMAIL = /@|https?:\/\/|www\./i;
/** Characters a search box may show as nothing, so nobody could see them go. */
const HIDDEN_CHARACTERS = /[\p{Cc}\p{Cf}\p{Co}\p{Cs}\p{Default_Ignorable_Code_Point}\u2800]/u;

export function checkTerm(raw: string): TermCheck {
  const term = raw.trim().replace(/\s+/g, " ");
  if (term.length < 2) {
    return { ok: false, message: "Type a product name or model number." };
  }
  if (HIDDEN_CHARACTERS.test(term)) {
    return { ok: false, message: "This text has hidden characters. Type the name instead of pasting it." };
  }
  if (term.length > MAX_TERM) {
    return { ok: false, message: "Keep the search under 120 characters." };
  }
  if (LINK_OR_EMAIL.test(term)) {
    return { ok: false, message: "Search by keyword or model number, not a link or email." };
  }
  return { ok: true, term };
}
