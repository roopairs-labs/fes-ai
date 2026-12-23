const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  "#39": "'",
  "#039": "'",
};

export function decodeEntities(value: string): string {
  return value
    .replace(/&#(\d+);/g, (_, code: string) => String.fromCodePoint(Number(code)))
    .replace(/&#x([0-9a-f]+);/gi, (_, code: string) =>
      String.fromCodePoint(Number.parseInt(code, 16)),
    )
    .replace(/&([a-z0-9#]+);/gi, (match, name: string) => ENTITIES[name.toLowerCase()] ?? match);
}

/** Strip tags, turn <br> into ", ", decode entities, collapse whitespace. */
export function htmlToText(value: string): string {
  return decodeEntities(value.replace(/<br\s*\/?>/gi, ", ").replace(/<[^>]*>/g, " "))
    .replace(/\s+/g, " ")
    .replace(/\s+,/g, ",")
    .replace(/(,\s*)+/g, ", ")
    .replace(/^[,\s]+|[,\s]+$/g, "")
    .trim();
}

/** Sources write empty as "", "null", "N/A" or whitespace. All of those become null. */
export function clean(value: string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  const text = htmlToText(String(value));
  if (text === "" || /^(null|undefined|n\/a|none|-)$/i.test(text)) return null;
  return text;
}

export function joinAddress(parts: Array<string | null | undefined>): string | null {
  const kept = parts.map(clean).filter((p): p is string => p !== null);
  return kept.length > 0 ? kept.join(", ") : null;
}

export function toCoordinate(value: unknown, limit: 90 | 180): number | null {
  const n = typeof value === "number" ? value : Number.parseFloat(String(value ?? ""));
  if (!Number.isFinite(n) || n === 0 || Math.abs(n) > limit) return null;
  return n;
}

/** An email address anywhere in the value, or a mailto: link. Contact emails are never republished. */
const EMAIL_LIKE = /^mailto:|[^\s@<>"'(),;:]+@[^\s@<>"'(),;:]+\.[a-z]{2,}/i;

export function isEmailLike(value: string): boolean {
  return EMAIL_LIKE.test(value);
}

/** Some sources put a contact email in a phone field; that is never a phone. */
export function toPhone(value: string | null | undefined): string | null {
  const text = clean(value);
  return text && !isEmailLike(text) ? text : null;
}

export function toWebsite(value: string | null | undefined): string | null {
  const text = clean(value);
  // An email typed into a website field would otherwise become https://user@host/.
  if (!text || text.includes("@") || isEmailLike(text)) return null;
  const withScheme = /^https?:\/\//i.test(text) ? text : `https://${text}`;
  try {
    return new URL(withScheme).toString();
  } catch {
    return null;
  }
}
