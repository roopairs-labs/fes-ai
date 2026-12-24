// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

import {
  checkTerm,
  listedPrice,
  reviewQty,
  toggleSelection,
  toListings,
  wantsStoreSearch,
  type Listing,
} from "./store-search";
import { StoreComparison, StoreResults } from "./store-search-results";
import { parseQuantity } from "./purchase-request";

function text(html: string): string {
  return html
    .replace(/<[^>]+>/g, " ")
    .replaceAll("&#x27;", "'")
    .replaceAll("&amp;", "&")
    .replace(/\s+/g, " ")
    .trim();
}

const HD: Listing = {
  store: "homedepot",
  title: "Packard 45/5 MFD 370V Round Run Capacitor",
  url: "https://www.homedepot.com/p/Packard-45-5-MFD-Capacitor/301234567",
  priceCents: 2497,
};
const LOWES: Listing = {
  store: "lowes",
  title: "Genteq 45/5 Dual Run Capacitor",
  url: "https://www.lowes.com/pd/Genteq-45-5-Capacitor/1000123456",
  priceCents: null,
};
const AMZ: Listing = {
  store: "amazon",
  title: "TRUE POWER 45+5 uF Capacitor",
  url: "https://www.amazon.com/dp/B07ABCDEF1",
  priceCents: 1599,
};
const AMZ2: Listing = { ...AMZ, title: "Another capacitor", url: "https://www.amazon.com/dp/B07ABCDEF2" };

describe("which prompts get a Find in stores button", () => {
  test.each([
    "where can I get a 45/5 MFD dual run capacitor?",
    "I need a replacement blower motor for a Carrier 58STA",
    "need 4 MERV 13 filters 20x25x1",
    "buy a Honeywell T6 Pro thermostat",
    "can we order a new contactor for the RTU",
    "looking for a replacement capacitor",
    "what's the part number for the inducer on this furnace",
    "is the Copeland ZP36 in stock anywhere",
    "price of a Rheem 40 gal water heater",
    "how much is a Fieldpiece SC680",
    "buy two of these https://www.homedepot.com/p/x/317191212",
  ])("yes: %s", (prompt: string) => {
    expect(wantsStoreSearch(prompt)).toBe(true);
  });

  test.each([
    "summarize this work order",
    "what does a run capacitor do?",
    "in order to fix the leak what should I check first",
    "explain error code E4 on a Daikin mini split",
    "I need 5 minutes to think",
    "draft an email to the customer about the delay",
    "",
  ])("no: %s", (prompt: string) => {
    expect(wantsStoreSearch(prompt)).toBe(false);
  });
});

describe("what may be sent as a search term", () => {
  test("the typed term, trimmed", () => {
    expect(checkTerm("  Packard   45/5  ")).toEqual({ ok: true, term: "Packard 45/5" });
  });
  test("never a link, an email, or next to nothing", () => {
    expect(checkTerm("https://www.homedepot.com/p/x/1").ok).toBe(false);
    expect(checkTerm("www.lowes.com/pd/x/1").ok).toBe(false);
    expect(checkTerm("bob@example.com").ok).toBe(false);
    expect(checkTerm(" a ").ok).toBe(false);
    expect(checkTerm("x".repeat(121)).ok).toBe(false);
  });
});

describe("results and picks", () => {
  test("listed USD, or Check price when the store gave none", () => {
    expect(listedPrice(2497)).toBe("$24.97");
    expect(listedPrice(null)).toBe("Check price");
  });

  test("results keep their store, drop repeats, and stop at five", () => {
    const raw = Array.from({ length: 8 }, (_, i) => ({
      title: `Item ${i}`,
      url: `https://www.amazon.com/dp/B00000000${i}`,
      priceCents: null,
    }));
    const listings = toListings([raw[0], raw[0], ...raw.slice(1)], "amazon");
    expect(listings.map((l) => l.title)).toEqual(["Item 0", "Item 1", "Item 2", "Item 3", "Item 4"]);
    expect(listings.every((l) => l.store === "amazon")).toBe(true);
  });

  test("picks are kept by URL across stores, up to three", () => {
    let picks = toggleSelection([], HD);
    picks = toggleSelection(picks, LOWES);
    picks = toggleSelection(picks, AMZ);
    expect(picks.map((p) => p.url)).toEqual([HD.url, LOWES.url, AMZ.url]);
    expect(toggleSelection(picks, AMZ2).map((p) => p.url)).toEqual([HD.url, LOWES.url, AMZ.url]);
    expect(toggleSelection(picks, { ...LOWES, title: "same url" }).map((p) => p.url)).toEqual([
      HD.url,
      AMZ.url,
    ]);
  });

  test("the prompt's quantity carries into review, else 1", () => {
    expect(reviewQty(parseQuantity("need 4 MERV 13 filters"))).toBe(4);
    expect(reviewQty(parseQuantity("where can I get a capacitor"))).toBe(1);
    expect(reviewQty(1000)).toBe(1);
  });
});

describe("what the results list shows", () => {
  const html = renderToStaticMarkup(
    <StoreResults items={[HD, LOWES, AMZ2]} selected={[HD, LOWES, AMZ]} onToggle={() => {}} />,
  );

  test("each result links to its own listing with its real price", () => {
    expect(html).toContain(`href="${HD.url}"`);
    expect(html).toContain(`href="${LOWES.url}"`);
    expect(text(html)).toContain("$24.97");
    expect(text(html)).toContain("Check price");
    expect(html).toContain('rel="noopener noreferrer"');
  });

  test("a fourth pick can't be added", () => {
    const amz2Button = html.match(/<button[^>]*aria-label="Add to comparison: Another capacitor"[^>]*>/)?.[0];
    expect(amz2Button).toMatch(/ disabled=""/);
    const hdButton = html.match(/<button[^>]*aria-label="Remove from comparison: Packard[^"]*"[^>]*>/)?.[0];
    expect(hdButton).not.toMatch(/ disabled=""/);
  });
});

describe("what the comparison shows", () => {
  const html = renderToStaticMarkup(
    <StoreComparison
      selected={[HD, LOWES]}
      onRemove={() => {}}
      renderReview={(l) => <span data-review={l.url}>Review request</span>}
    />,
  );
  const shown = text(html);

  test("listed price or Check price, never a made-up value", () => {
    expect(shown).toContain("$24.97 listed");
    expect(shown).toContain("Check price");
    expect(shown).not.toMatch(/\$0\.00|In stock|Fits|Pack of/);
  });

  test("fit, stock and pack size are marked unverified for every pick", () => {
    expect(shown.match(/Not verified/g)?.length).toBe(6);
    expect(shown).toContain("Fit");
    expect(shown).toContain("Stock");
    expect(shown).toContain("Pack size");
  });

  test("sources name the store and link to the listing", () => {
    expect(shown).toContain("Home Depot");
    expect(shown).toContain("Lowe's");
    expect(html.match(new RegExp(`href="${HD.url}"`, "g"))?.length).toBe(2);
  });

  test("review is offered per pick with that pick's URL", () => {
    expect(html).toContain(`data-review="${HD.url}"`);
    expect(html).toContain(`data-review="${LOWES.url}"`);
    expect(shown).toContain("doesn't buy anything");
  });

  test("no picks draws nothing, and no long dashes anywhere", () => {
    expect(
      renderToStaticMarkup(<StoreComparison selected={[]} onRemove={() => {}} renderReview={() => null} />),
    ).toBe("");
    expect(html).not.toContain("\u2014");
  });
});
