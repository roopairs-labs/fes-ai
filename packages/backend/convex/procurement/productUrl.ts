/* The one rulebook for which product links may become a purchase request.
   Shared by the chat (the "Request purchase" link under a user message)
   and the Orders backend, so the two can never disagree about what's safe.

   Deliberately narrow: four US vendors, one product-page shape each, an
   exact host match, and nothing forwarded that the vendor page doesn't
   need. Query strings and fragments are dropped (tracking, affiliate tags,
   session tokens), credentials and ports are refused outright, and slugs
   must be plain unescaped text, so a percent escape can't smuggle a slash,
   a dot segment, or a control character into the canonical link. Short
   links (amzn.to, a.co) are opaque redirects and stay out; so does every
   vendor not listed here. Pure and dependency-free: safe to import from
   both the browser and Convex functions. */

export type ProductLink = {
  /** Canonical https product URL, no query, no fragment. */
  url: string;
  /** Human words from the URL slug, when the link carries one. */
  title?: string;
};

export type ProductVendor = "homedepot" | "lowes" | "amazon" | "grainger";

export const PRODUCT_VENDOR_LABELS: Record<ProductVendor, string> = {
  homedepot: "Home Depot",
  lowes: "Lowe's",
  amazon: "Amazon",
  grainger: "Grainger",
};

const MAX_RAW_LENGTH = 2048;
const MAX_TITLE_LENGTH = 120;

/* Plain slug text only: letters, digits, dot, underscore, tilde, hyphen. */
const SLUG = "[A-Za-z0-9][A-Za-z0-9._~-]{0,199}";

type Rule = {
  vendor: ProductVendor;
  hosts: readonly string[];
  match: (path: string) => { path: string; itemId: string; slug?: string } | null;
};

const RULES: readonly Rule[] = [
  {
    vendor: "homedepot",
    hosts: ["homedepot.com", "www.homedepot.com"],
    match: (path) => {
      const m = new RegExp(`^/p/(?:(${SLUG})/)?(\\d{6,12})/?$`).exec(path);
      if (!m) return null;
      const [, slug, id] = m;
      return { itemId: id, path: slug ? `/p/${slug}/${id}` : `/p/${id}`, slug };
    },
  },
  {
    vendor: "lowes",
    hosts: ["lowes.com", "www.lowes.com"],
    match: (path) => {
      const m = new RegExp(`^/pd/(?:(${SLUG})/)?(\\d{4,12})/?$`).exec(path);
      if (!m) return null;
      const [, slug, id] = m;
      return { itemId: id, path: slug ? `/pd/${slug}/${id}` : `/pd/${id}`, slug };
    },
  },
  {
    vendor: "amazon",
    hosts: ["amazon.com", "www.amazon.com"],
    match: (path) => {
      /* /dp/ASIN, /Some-Slug/dp/ASIN, /gp/product/ASIN, each optionally
         trailed by /ref=... — all collapse to /dp/ASIN. */
      const m = new RegExp(
        `^/(?:(${SLUG})/)?(?:dp|gp/product)/([A-Za-z0-9]{10})(?:/[A-Za-z0-9._~=-]{0,200})?/?$`,
      ).exec(path);
      if (!m) return null;
      const [, slug, asin] = m;
      return { itemId: asin.toUpperCase(), path: `/dp/${asin.toUpperCase()}`, slug };
    },
  },
  {
    vendor: "grainger",
    hosts: ["grainger.com", "www.grainger.com"],
    match: (path) => {
      const m = /^\/product\/([A-Za-z0-9][A-Za-z0-9-]{0,199})\/?$/.exec(path);
      if (!m) return null;
      const segment = m[1];
      /* The Grainger item number closes the segment: 4-12 alphanumerics
         with at least one digit (e.g. 48XW37). */
      const item = segment.slice(segment.lastIndexOf("-") + 1);
      if (!/^[A-Za-z0-9]{4,12}$/.test(item) || !/\d/.test(item)) return null;
      const slug = segment.length > item.length ? segment.slice(0, -item.length - 1) : undefined;
      return { itemId: item.toUpperCase(), path: `/product/${segment}`, slug };
    },
  },
];

function titleFromSlug(slug: string | undefined): string | undefined {
  if (!slug) return undefined;
  const words = slug.replace(/[-_]+/g, " ").replace(/\s+/g, " ").trim();
  if (words.length < 3 || !/[A-Za-z]/.test(words)) return undefined;
  return words.length > MAX_TITLE_LENGTH
    ? words.slice(0, MAX_TITLE_LENGTH).trimEnd()
    : words;
}

/** Which vendor a canonical (or raw) product link belongs to, if any. */
export function productVendor(raw: string): ProductVendor | null {
  return parseProductItem(raw)?.vendor ?? null;
}

/**
 * Parse a pasted product link into its canonical form, or null when it
 * isn't one of the allowed product pages. Accepts `https://`, `http://`,
 * or a bare `www.` address; always returns https on the vendor's www host.
 */
export function parseProductUrl(raw: string): ProductLink | null {
  const result = parseProductItem(raw);
  if (!result) return null;
  return result.title === undefined
    ? { url: result.url }
    : { url: result.url, title: result.title };
}

/** Stable identity across optional URL slugs and tracking parameters. */
export function parseProductItem(
  raw: string,
): (ProductLink & { vendor: ProductVendor; itemKey: string }) | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_RAW_LENGTH) return null;
  /* Whitespace, controls, or backslashes inside a link are never benign. */
  if (/[\s\\\u0000-\u001F\u007F]/.test(trimmed)) return null;

  const withScheme = /^www\./i.test(trimmed) ? `https://${trimmed}` : trimmed;
  if (!/^https?:\/\//i.test(withScheme)) return null;

  let parsed: URL;
  try {
    parsed = new URL(withScheme);
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
  if (parsed.username !== "" || parsed.password !== "") return null;
  if (parsed.port !== "") return null;

  const host = parsed.hostname.toLowerCase();
  const rule = RULES.find((candidate) => candidate.hosts.includes(host));
  if (!rule) return null;

  /* Any escape in the path means the slug wasn't plain text (or the URL
     parser had to encode something): refuse rather than decode. */
  if (parsed.pathname.includes("%")) return null;

  const match = rule.match(parsed.pathname);
  if (!match) return null;

  const canonicalHost = rule.hosts.find((h) => h.startsWith("www."))!;
  const title = titleFromSlug(match.slug);
  return {
    vendor: rule.vendor,
    itemKey: `${rule.vendor}:${match.itemId}`,
    url: `https://${canonicalHost}${match.path}`,
    ...(title === undefined ? {} : { title }),
  };
}
