// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

import { findPurchaseRequests } from "./purchase-request";
import {
  PurchaseRequestList,
  purchaseRequestsAllowed,
} from "./purchase-request-cta";

const ASK =
  "buy two of these https://www.homedepot.com/p/Milwaukee-M18-FUEL-Hammer-Drill-2904-22/317191212?MERCH=x";

function text(html: string): string {
  return html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
}

describe("what the prompt's owner sees", () => {
  const html = renderToStaticMarkup(
    <PurchaseRequestList requests={findPurchaseRequests(ASK)} />,
  );
  const shown = text(html);

  test("a closed review button, not a link: nothing opens or sends on its own", () => {
    expect(html).not.toContain("href=");
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain('type="button"');
    expect(shown).not.toContain("Send for approval");
    expect(html).not.toContain("MERCH");
  });

  test("says review comes first and checkout stays manual", () => {
    expect(shown).toContain("Request 2 × Home Depot item");
    expect(shown).toContain("Milwaukee M18 FUEL Hammer Drill 2904 22");
    expect(shown).toContain("Review it here, then send it for approval.");
    expect(shown).toContain("Nothing is bought until an approver checks out");
    expect(shown).not.toContain("This creates");
    expect(shown.replace("Nothing is bought until", "").toLowerCase()).not.toMatch(/\b(?:purchased|ordered|bought|placed)\b/);
    expect(html).not.toContain("\u2014");
  });

  test("nothing to request draws nothing", () => {
    expect(renderToStaticMarkup(<PurchaseRequestList requests={[]} />)).toBe("");
  });
});

describe("where the links may appear", () => {
  const ok = {
    isAuthenticated: true,
    incognito: false,
    threadId: "j57abc",
    locked: false,
  };

  test("an ordinary signed-in thread", () => {
    expect(purchaseRequestsAllowed(ok)).toBe(true);
  });
  test("never signed out", () => {
    expect(purchaseRequestsAllowed({ ...ok, isAuthenticated: false })).toBe(false);
  });
  test("never incognito", () => {
    expect(purchaseRequestsAllowed({ ...ok, incognito: true })).toBe(false);
  });
  test("never locked", () => {
    expect(purchaseRequestsAllowed({ ...ok, locked: true })).toBe(false);
  });
  test("never off a thread route (home, share viewer, debug)", () => {
    expect(purchaseRequestsAllowed({ ...ok, threadId: null })).toBe(false);
    expect(purchaseRequestsAllowed({ ...ok, threadId: "" })).toBe(false);
  });
});
