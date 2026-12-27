import type {
  CoverageState,
  Evidence,
  Hours,
} from "@whirl/backend/convex/fes/schemas";

/* Pure copy and link helpers shared by the FES cards. The honest-label rules
   (BRIEF.md) live here once: "Listed by" only for issuer evidence, hours as
   published or "Hours not confirmed", unknown coverage reads "Coverage not
   confirmed". */

export const HOURS_NOT_CONFIRMED = "Hours not confirmed";
export const NOT_ON_FILE = "Not on file";
export const SOURCE_NOT_ON_FILE = "Source not on file";

export const COVERAGE_COPY: Record<CoverageState, string> = {
  covered: "Covers this area",
  edge: "On the edge of their area",
  not_listed: "Area listed doesn't include this",
  unknown: "Coverage not confirmed",
};

/** Coverage in the directory's own words, or the plain state when it gave none. */
export function coverageText(state: CoverageState, reason: string): string {
  return state === "unknown" || !reason.trim() ? COVERAGE_COPY[state] : reason;
}

const US_PHONE =
  /(?:^|[^\d\s().+-])[\s().-]*(?:(\+?1)[^\da-z]{0,3})?([2-9]\d{2})[^\da-z]{0,3}([2-9]\d{2})[^\da-z]{0,3}(\d{4})(?!\d)/i;
const WHOLE_NUMBER = /^(?:(?:\+?1)?[2-9]\d{2}[2-9]\d{6}|\+[2-9]\d{7,14})$/;
const EXTENSION = /[\s,;]*(?:ext(?:ension)?|x)\.?\s*(\d{1,6})$/i;

/** Sources type phones every way there is. A lone US number reads one way on
 *  every card; anything else stays as typed, and dials its first number. A
 *  number spelled with letters dials only when its digits are a whole number,
 *  as in "888-SERVANT (737-8268)". */
function readPhone(phone: string): { text: string; dial: string } {
  const typed = phone.trim();
  const [suffix, extension] = EXTENSION.exec(typed) ?? [""];
  const number = typed.slice(0, typed.length - suffix.length);
  const us = US_PHONE.exec(number);
  if (!us) {
    const digits = number.replace(/[^\d+]/g, "");
    return { text: typed, dial: /[a-z]/i.test(number) && !WHOLE_NUMBER.test(digits) ? "" : digits };
  }
  const [match, country = "", area, exchange, line] = us;
  const alone = match.length === number.length;
  return {
    text: alone ? `(${area}) ${exchange}-${line}${extension ? ` ext. ${extension}` : ""}` : typed,
    dial: country + area + exchange + line,
  };
}

/** "714-630-3569" -> "(714) 630-3569" */
export function formatPhone(phone: string): string {
  return readPhone(phone).text;
}

/** Digits-only tel: link, or null when there's nothing dialable. */
export function telHref(phone: string | null | undefined): string | null {
  if (!phone) return null;
  const { dial } = readPhone(phone);
  return dial.length >= 7 ? `tel:${dial}` : null;
}

/** Encoded all but the "@", so an unusual address reaches the mail app whole. */
export function mailtoHref(email: string | null | undefined): string | null {
  if (!email || !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(email)) return null;
  return `mailto:${encodeURIComponent(email).replace("%40", "@")}`;
}

/** Only http(s) links leave the app; anything else renders as plain text. */
export function safeHref(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" || parsed.protocol === "http:"
      ? parsed.toString()
      : null;
  } catch {
    return null;
  }
}

export function formatMiles(miles: number | null): string | null {
  if (miles === null) return null;
  const tenths = Math.round(miles * 10) / 10;
  return tenths > 0 && tenths < 10 ? `${tenths.toFixed(1)} mi` : `${Math.round(miles)} mi`;
}

/** "east-bay-refrigeration" -> "East Bay Refrigeration", for slug-only spots. */
export function titleFromSlug(slug: string): string {
  return slug
    .split(/[-_]+/)
    .filter(Boolean)
    .map((word) => word[0].toUpperCase() + word.slice(1))
    .join(" ");
}

/** Hours as published. A saved result's `openNow` was true when it was
 * fetched, not when it is read, and the contract carries no structured hours
 * or time zone to recompute it, so no "Open now" badge is shown. */
export function hoursLine(hours: Hours | undefined): string {
  if (!hours || hours.state === "not_confirmed") return HOURS_NOT_CONFIRMED;
  return hours.text.trim() || HOURS_NOT_CONFIRMED;
}

/* The directory names a source by id. A source the locator card also shows
   has the same name on both. */
const SOURCE_NAMES = new Map([
  ["census_geocoder", "U.S. Census geocoder"],
  ["cfesa", "CFESA member directory"],
  ["company_site", "Company website"],
  ["company_site_service_area", "Company website"],
  ["jackson_wws", "Jackson Find a Service Agent"],
  ["mafsi", "MAFSI"],
  ["princecastle", "Prince Castle"],
]);

/** "jackson_wws" -> "Jackson Find a Service Agent". An id with no name here
 *  reads as words, and a name stays as written. */
export function sourceName(source: string): string {
  const isId = /^[a-z0-9]+(?:[_-][a-z0-9]+)*$/.test(source);
  return SOURCE_NAMES.get(source) ?? (isId ? titleFromSlug(source) : source);
}

/** Only issuer evidence may say "Listed by". A company's claim opens with
 * "Company says", and anyone else's "Listed by" reads as the source that
 * reported it. */
export function evidenceText(evidence: Evidence): string {
  const { assertedBy, label, source } = evidence;
  switch (assertedBy) {
    case "issuer":
      return label;
    case "company_says":
      return /^company says\b/i.test(label) ? label : "Company says";
    case "third_party":
      return source ? `Per ${sourceName(source)}` : "Per a third-party source";
    default:
      if (!/^listed by\b/i.test(label)) return label;
      return source ? `Per ${sourceName(source)}` : SOURCE_NOT_ON_FILE;
  }
}

/** On a manufacturer's own list. Issuer evidence alone doesn't say so: a
 * MAFSI rep list is issuer-backed too. */
export function isManufacturerListing(link: { relation: string; evidence: Evidence }): boolean {
  return link.relation === "listed_by" && link.evidence.assertedBy === "issuer";
}

/** Each source once, as last seen. The directory sends one entry per page it read. */
export function uniqueSources(sources: Evidence[]): { name: string; evidence: Evidence }[] {
  const byName = new Map<string, Evidence>();
  for (const evidence of sources) {
    const name = evidence.source ? sourceName(evidence.source) : evidenceText(evidence);
    const kept = byName.get(name);
    if (!kept || (evidence.seenAt ?? "") > (kept.seenAt ?? "")) byName.set(name, evidence);
  }
  return [...byName].map(([name, evidence]) => ({ name, evidence }));
}

export function formatSeen(seenAt: string | null): string | null {
  if (!seenAt) return null;
  const date = new Date(`${seenAt.slice(0, 10)}T12:00:00Z`);
  if (Number.isNaN(date.getTime())) return null;
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  }).format(date);
}

export function plural(count: number, word: string, many = `${word}s`) {
  return `${count} ${count === 1 ? word : many}`;
}

export function sentenceCase(text: string): string {
  return text ? text[0].toUpperCase() + text.slice(1) : text;
}
