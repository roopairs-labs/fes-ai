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

export const COVERAGE_COPY: Record<CoverageState, string> = {
  covered: "Covers this area",
  edge: "On the edge of their area",
  not_listed: "Area listed doesn't include this",
  unknown: "Coverage not confirmed",
};

/** Digits-only tel: link, or null when there's nothing dialable. */
export function telHref(phone: string | null | undefined): string | null {
  if (!phone) return null;
  const digits = phone.replace(/[^\d+]/g, "");
  return digits.length >= 7 ? `tel:${digits}` : null;
}

export function mailtoHref(email: string | null | undefined): string | null {
  if (!email || !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(email)) return null;
  return `mailto:${email}`;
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
  return miles < 10 ? `${miles.toFixed(1)} mi` : `${Math.round(miles)} mi`;
}

/** "east-bay-refrigeration" -> "East Bay Refrigeration", for slug-only spots. */
export function titleFromSlug(slug: string): string {
  return slug
    .split(/[-_]+/)
    .filter(Boolean)
    .map((word) => word[0].toUpperCase() + word.slice(1))
    .join(" ");
}

export function hoursLine(hours: Hours | undefined): {
  text: string;
  tone: "open" | "closed" | "muted";
} {
  if (!hours || hours.state === "not_confirmed") {
    return { text: HOURS_NOT_CONFIRMED, tone: "muted" };
  }
  if (hours.openNow === "open") return { text: `Open now · ${hours.text}`, tone: "open" };
  if (hours.openNow === "closed") return { text: `Closed now · ${hours.text}`, tone: "closed" };
  return { text: hours.text, tone: "muted" };
}

/** Issuer evidence may say "Listed by"; everything else reads as a claim.
 * A third party's label can still say "Listed by", so it reads as the source
 * that reported it instead. */
export function evidenceText(evidence: Evidence): string {
  switch (evidence.assertedBy) {
    case "issuer":
      return evidence.label;
    case "company_says":
      return "Company says";
    case "third_party":
      return evidence.source ? `Per ${evidence.source}` : "Per a third-party source";
    default:
      return evidence.label;
  }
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
