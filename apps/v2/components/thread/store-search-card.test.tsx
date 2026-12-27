// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { describe, expect, test } from "bun:test";
import { ConvexProvider, ConvexReactClient } from "convex/react";
import { renderToStaticMarkup } from "react-dom/server";

import { listingsInOrder, storeNotes } from "@whirl/backend/convex/storeSearch/listings";

import { fesCompletedLabel, fesPhaseAction } from "@/lib/fes-activity";
import { STORE_SEARCH_FIXTURES, storeSearchPhase } from "@/test/fixtures/store-search";
import { FES_RENDERERS } from "./fes/renderers";
import { StoreSearchBox } from "./store-search-box";
import type { MessagePhase } from "@/lib/messages";

/* The store search card, rendered through the same registry the thread uses:
   the words that were sent, every store accounted for, and nothing the stores
   didn't say. */

// Never connects: a card only calls the server when Search is pressed.
const convex = new ConvexReactClient("https://example.test");

function html(phase: MessagePhase, messageTerminal = true): string {
  const node = FES_RENDERERS.fes_products({ phase, key: 0, animate: false, order: 0, messageTerminal, messageId: "m1" });
  return renderToStaticMarkup(<ConvexProvider client={convex}>{node}</ConvexProvider>);
}

const fixture = (id: string) => {
  const found = STORE_SEARCH_FIXTURES.find((entry) => entry.id === id);
  if (!found) throw new Error(`no fixture ${id}`);
  return html(found.phase);
};

function text(markup: string): string {
  return markup
    .replace(/<[^>]+>/g, " ")
    .replaceAll("&#x27;", "'")
    .replaceAll("&amp;", "&")
    .replace(/\s+/g, " ")
    .trim();
}
const read = (id: string) => text(fixture(id));

describe("the store search card", () => {
  for (const { id, label } of STORE_SEARCH_FIXTURES) {
    test(`${label} renders, with no em dash and no claim about fit or stock`, () => {
      const markup = fixture(id);
      expect(markup.length).toBeGreaterThan(40);
      expect(markup).not.toContain("\u2014");
      expect(text(markup)).not.toMatch(/\bin stock\b|\bfits\b|\bcompatible part\b|\bverified\b/i);
    });
  }

  test("the words show once they are sent, while the stores answer", () => {
    expect(read("stores-searching")).toBe("Home Depot, Lowe's and Amazon · searching");
    const markup = html(storeSearchPhase({ status: "searched", stores: [], searchedAt: "2026-12-27T08:00:00.000Z" }), false);
    expect(markup).toContain('aria-busy="true"');
    expect(text(markup)).toBe(
      "“Vulcan fryer thermostat” at Home Depot, Lowe's and Amazon · searching Only the words above were sent, through Zinc, which searches the stores.",
    );
  });

  test("a reply that ended before the stores answered still shows what was sent", () => {
    const markup = fixture("stores-ended");
    expect(markup).not.toContain("aria-busy");
    const out = text(markup);
    expect(out).toContain("“Vulcan fryer thermostat” at Home Depot, Lowe's and Amazon · search not completed");
    expect(out).toContain("The reply ended before the stores answered.");
    expect(out).toContain("Only the words above were sent");
    expect(out).not.toContain("No products found");
  });

  test("shows the exact words that were sent, where they went, and that nothing else did", () => {
    const out = read("stores-results");
    expect(out).toContain("“Vulcan fryer thermostat” at Home Depot, Lowe's and Amazon · 8 products");
    expect(out).toContain("Only the words above were sent, through Zinc, which searches the stores.");
  });

  test("each product has its whole title, its price in words when missing, its store and its own link", () => {
    const markup = fixture("stores-results");
    expect(markup).toContain('href="https://www.homedepot.com/p/Sample-Part/300000000"');
    expect(markup).toContain('href="https://www.amazon.com/dp/B00SAMPLE0"');
    expect(markup).not.toContain("line-clamp");
    expect(markup).not.toContain("truncate");
    const out = text(markup);
    expect(out).toContain("54 Inch Capillary, OEM Quality");
    expect(out).toContain("$84.20 Home Depot");
    expect(out).toContain("No price listed Lowe's");
    expect(out).toContain("Fit and stock aren't checked");
  });

  test("each store's best match comes first, and the rest are one press away", () => {
    const out = read("stores-results");
    const at = (words: string) => out.indexOf(words);
    expect(at("Capillary $84.20")).toBeLessThan(at("$91.00"));
    expect(at("$91.00")).toBeLessThan(at("$38.99"));
    expect(at("$38.99")).toBeLessThan(at("$61.99"));
    expect(out).toContain("Show all 8");
    expect(out).not.toContain("Sample Thermostat Knob for Fryers");
  });

  test("a store that didn't answer is named, and so is one with no matches", () => {
    const out = read("stores-one-failed");
    expect(out).toContain("3 products");
    expect(out).toContain("Lowe's didn't answer, so its products aren't shown.");
    expect(out).toContain("Amazon had no matches.");
  });

  test("no matches and no answer are different things", () => {
    expect(read("stores-no-match")).toContain("no matches No products found. Try the part number, or fewer words.");
    const out = read("stores-no-answer");
    expect(out).toContain("search not completed");
    expect(out).toContain("nothing was found or ruled out");
    expect(out).not.toContain("No products found");
  });

  test("someone who can't request purchases sees the products without the button", () => {
    expect(read("stores-results")).not.toContain("Request purchase");
  });

  test("words the person didn't type wait in a box they can change", () => {
    const markup = fixture("stores-waiting");
    expect(markup).toContain('value="Frymaster 8262 thermostat"');
    const out = text(markup);
    expect(out).toContain("not searched yet");
    expect(out).toContain("You didn't type “Frymaster” or “8262” in this chat, so check the search before it's sent.");
    expect(out).toContain("Pressing Search sends only the words in the box");
    expect(out).not.toContain("were sent");
  });

  test("a long list of words the person didn't type isn't spelled out", () => {
    const phase = storeSearchPhase({ status: "waiting", notTyped: ["a1", "b2", "c3", "d4"] }, { term: "a1 b2 c3 d4" });
    expect(text(html(phase))).toContain("You didn't type some of these words in this chat");
  });

  test("the limit reads plainly", () => {
    expect(read("stores-limit")).toBe("Too many searches. Please wait a minute.");
  });
});

describe("the search box", () => {
  const box = (props: Partial<Parameters<typeof StoreSearchBox>[0]>) =>
    renderToStaticMarkup(<StoreSearchBox initialTerm="fryer thermostat" busy={false} error={null} onSearch={() => {}} {...props} />);

  test("says why the last search didn't work, on the field itself", () => {
    const markup = box({ error: "None of the stores answered. Try again in a minute." });
    const id = markup.match(/<p id="([^"]+)" role="alert"/)?.[1];
    expect(id).toBeTruthy();
    expect(markup).toContain(`aria-describedby="${id}"`);
    expect(markup).toContain('aria-invalid="true"');
  });

  test("while searching, the words hold still and the old error is gone", () => {
    const markup = box({ busy: true, error: "None of the stores answered. Try again in a minute." });
    expect(markup).toContain("readOnly");
    expect(text(markup)).toBe("Searching…");
  });

  test("the field takes no more than the server does", () => {
    expect(box({})).toContain('maxLength="120"');
  });
});

describe("what the answers say", () => {
  const product = (title: string) => ({ title, url: `https://www.amazon.com/dp/${title}`, priceCents: null });

  test("ranks go across stores before they go down", () => {
    const listings = listingsInOrder([
      { store: "homedepot", status: "ok", products: [product("h1"), product("h2"), product("h3")] },
      { store: "lowes", status: "failed" },
      { store: "amazon", status: "ok", products: [product("a1"), product("a2")] },
    ]);
    expect(listings.map(({ title }) => title)).toEqual(["h1", "a1", "h2", "a2", "h3"]);
    expect(listings[1].store).toBe("amazon");
  });

  test("two stores that failed read as two", () => {
    expect(
      storeNotes([
        { store: "homedepot", status: "failed" },
        { store: "lowes", status: "failed" },
        { store: "amazon", status: "ok", products: [product("a1")] },
      ]),
    ).toEqual(["Home Depot and Lowe's didn't answer, so their products aren't shown."]);
  });

  test("the activity line names the stores", () => {
    expect(fesPhaseAction("fes_products")).toBe("Searching the stores");
    expect(fesCompletedLabel("fes_products", false)).toBe("Searched the stores");
    expect(fesCompletedLabel("fes_products", true)).toBe("Couldn't search the stores");
  });
});
