/* Convex full-text search takes at most 16 terms per query
   (docs.convex.dev/search/text-search). Its tokenizer splits on anything
   that isn't a letter or digit, so a model number like "RTU-48C/3.5" is
   several terms. Both the client (before it asks) and the server (before
   it searches) clamp with this, so a long or punctuation-heavy query
   searches its first 16 terms instead of failing. */

export const SEARCH_MAX_TERMS = 16;

export function clampSearchTerms(raw: string): { text: string; clamped: boolean } {
  const terms = raw.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  return {
    text: terms.slice(0, SEARCH_MAX_TERMS).join(" "),
    clamped: terms.length > SEARCH_MAX_TERMS,
  };
}
