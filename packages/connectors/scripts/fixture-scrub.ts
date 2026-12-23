import { isEmailLike } from "../src/core/text";

/* Scrubbing for captured fixtures, kept apart from capture-fixtures.ts so it
   can be tested without a network run. Contact emails are not needed by any
   parser and must not be republished in this public repo. */

/** Blanks any email-like string, and every string under an email-named key. */
export function stripEmails(value: unknown): unknown {
  if (typeof value === "string") return isEmailLike(value) ? "" : value;
  if (Array.isArray(value)) return value.map(stripEmails);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [
        k,
        /e-?mail/i.test(k) && typeof v === "string" ? "" : stripEmails(v),
      ]),
    );
  }
  return value;
}

/** The markers[] fields the Jackson parser reads. Everything else is dropped. */
const JACKSON_FIELDS = [
  "title",
  "lat",
  "lng",
  "contact_category",
  "contact_company_name",
  "contact_company_street_address",
  "contact_company_city_state_zip",
  "contact_company_phone",
  "company_toll_free_phone",
  "contact_company_website_url",
];

/** A kept `key: value,` line whose value holds an email comes back as `key: "",`. */
function scrubLine(line: string): string {
  const match = /^(\w+):\s*(.*?)(,?)$/.exec(line);
  if (!match || !isEmailLike(match[2] ?? "")) return line;
  return `${match[1]}: ""${match[3]}`;
}

/** Keep only the markers[] entries and the parser's fields, with email-like values blanked. */
export function trimJacksonMarkers(html: string, sourceUrl: string): string {
  const blocks = [...html.matchAll(/markers\[(\d+)\]\s*=\s*\{([\s\S]*?)\};/g)].map(([, i, body]) => {
    const lines = (body ?? "")
      .split("\n")
      .map((l) => l.trim())
      .filter((l) => JACKSON_FIELDS.some((k) => l.startsWith(`${k}:`)))
      .map(scrubLine);
    return `\t\t\tmarkers[${i}] = {\n\t\t\t\t${lines.join("\n\t\t\t\t")}\n\t\t\t};`;
  });
  if (blocks.length === 0) throw new Error("jackson: markers not found");
  return `<!doctype html>\n<!-- Trimmed capture of ${sourceUrl}: only the markers[] script, parser fields only. -->\n<html><body>\n<script>\n\t\tvar markers = [];\n${blocks.join("\n")}\n</script>\n</body></html>\n`;
}
