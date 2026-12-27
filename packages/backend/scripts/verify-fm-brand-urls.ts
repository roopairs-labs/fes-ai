// Checks that the links in the parts playbook's brand table still open.
// Run: bun scripts/verify-fm-brand-urls.ts   (exits 1 on a broken link)
//
// It opens a maker's pages only when our terms review cleared the maker (packages/connectors).
// Every other link is listed for a person to open in a browser.
import { CONNECTORS, PoliteHttp, RobotsDisallowedError, sameBrand, SourceHttpError } from "@fes/connectors";

import { BRAND_RESOURCES, type BrandResource } from "../convex/builtinSkills/brandResources";

type Outcome = { result: "ok" | "broken" | "by hand"; why: string | null };
type LinkCheck = Outcome & { brand: string; field: (typeof FIELDS)[number]; url: string };

const FIELDS = ["parts", "manuals", "serviceLocator", "warranty"] as const;
const REFUSALS = [401, 403, 429, 451];
/** PoliteHttp's own status for a redirect to another host, which it does not follow. */
const REDIRECTED_AWAY = 310;

export async function checkBrandLinks(rows: readonly BrandResource[], http: PoliteHttp): Promise<LinkCheck[]> {
  const checks: LinkCheck[] = [];
  for (const row of rows) {
    const cleared = isCleared(row.brand);
    for (const field of FIELDS) {
      const url = row[field];
      if (url === null) continue;
      const outcome = cleared ? await open(http, url) : byHand("our terms review does not clear this maker for scripts");
      checks.push({ brand: row.brand, field, url, ...outcome });
    }
  }
  return checks;
}

function isCleared(brand: string): boolean {
  return CONNECTORS.some(
    ({ brands, terms }) => terms.status === "allowed" && brands.some((name) => sameBrand(name, brand)),
  );
}

/** Opens one page. PoliteHttp reads robots.txt first, spaces the requests and names FES AI. */
async function open(http: PoliteHttp, url: string): Promise<Outcome> {
  try {
    await http.text(url);
    return { result: "ok", why: null };
  } catch (error) {
    if (error instanceof RobotsDisallowedError) return byHand("robots.txt keeps scripts out, or could not be read");
    if (!(error instanceof SourceHttpError)) return broken(error instanceof Error ? error.message : String(error));
    if (error.status === REDIRECTED_AWAY) return byHand("redirects to another address");
    if (REFUSALS.includes(error.status)) return byHand(`the site refused us with HTTP ${error.status}`);
    return broken(`HTTP ${error.status}`);
  }
}

function byHand(why: string): Outcome {
  return { result: "by hand", why };
}

function broken(why: string): Outcome {
  return { result: "broken", why };
}

if (import.meta.main) {
  const checks = await checkBrandLinks(BRAND_RESOURCES, new PoliteHttp());
  for (const { result, brand, field, url, why } of checks) {
    console.log(`${result.padEnd(7)} ${brand} ${field} ${url}${why ? ` (${why})` : ""}`);
  }
  const count = (result: Outcome["result"]) => checks.filter((check) => check.result === result).length;
  console.log(`${count("ok")} open, ${count("broken")} broken, ${count("by hand")} to open by hand`);
  process.exit(count("broken") > 0 ? 1 : 0);
}
