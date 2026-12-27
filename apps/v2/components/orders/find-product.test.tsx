// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { describe, expect, test } from "bun:test";
import { ConvexProvider, ConvexReactClient } from "convex/react";
import type { ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { EMPTY_DRAFT } from "./order-model";
import { RequestForm } from "./request-form";

/* Where a purchase request offers the store search. Searching and choosing are
   in e2e/store-search.e2e.ts. */

// Never connects: the search only calls the server when Search is pressed.
const convex = new ConvexReactClient("https://example.test");

function form(props: Partial<ComponentProps<typeof RequestForm>>): string {
  return renderToStaticMarkup(
    <ConvexProvider client={convex}>
      <RequestForm initial={EMPTY_DRAFT} onSubmit={async () => {}} onCancel={() => {}} {...props} />
    </ConvexProvider>,
  );
}

describe("the store search on a purchase request", () => {
  test("comes first, and says what is sent and where", () => {
    const html = form({ storeSearch: true });
    expect(html).toContain("Find a product");
    expect(html).toContain('role="search"');
    expect(html.indexOf('role="search"')).toBeLessThan(html.indexOf("Product link"));
    expect(html).toContain("Pressing Search sends only the words in the box, through Zinc");
    expect(html).toContain("Home Depot, Lowe&#x27;s and Amazon");
    expect(html).not.toContain("\u2014");
  });

  test("is only there when the page asks for it, not whenever the link is empty", () => {
    expect(form({})).not.toContain('role="search"');
    expect(form({ droppedUrl: true })).not.toContain('role="search"');
  });

  test("holds still while the request is sending", () => {
    expect(form({ storeSearch: true })).not.toMatch(/<fieldset[^>]* disabled/);
    expect(form({ storeSearch: true, pending: new Promise(() => {}) })).toMatch(/<fieldset[^>]* disabled/);
  });
});
