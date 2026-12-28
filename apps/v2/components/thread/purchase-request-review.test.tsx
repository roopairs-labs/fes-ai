// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

import { isClosed, validateDraft } from "@/components/orders/order-model";
import { RequestForm } from "@/components/orders/request-form";
import { STATUS_META } from "@/components/orders/status-pill";
import {
  type Asked,
  AskedBefore,
  draftFrom,
  orderHref,
  PurchaseReview,
  reviewDraft,
  reviewIsStale,
  SentReceipt,
} from "./purchase-request-review";

/* The in-chat review: it only prefills the Orders form, a person presses
   Send for approval, the form dies with its route, user or workspace, and
   what's left after sending points at the server's own id. */

const HD =
  "https://www.homedepot.com/p/Milwaukee-M18-FUEL-Hammer-Drill-2904-22/317191212?MERCH=x";
const HD_CANON = "https://www.homedepot.com/p/Milwaukee-M18-FUEL-Hammer-Drill-2904-22/317191212";

function text(html: string): string {
  return html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
}

describe("prefill", () => {
  test("canonical link, the asked quantity, and the given title", () => {
    const { draft, droppedUrl } = reviewDraft({ url: HD, title: "Hammer drill", qty: 2 });
    expect(droppedUrl).toBe(false);
    expect(draft).toMatchObject({ url: HD_CANON, title: "Hammer drill", quantity: "2", maxPrice: "", shipTo: "", po: "" });
  });

  test("no title falls back to the link's own name", () => {
    expect(reviewDraft({ url: HD, qty: 1 }).draft.title).toBe("Milwaukee M18 FUEL Hammer Drill 2904 22");
  });

  test("an unsupported link starts empty and is flagged", () => {
    const { draft, droppedUrl } = reviewDraft({ url: "https://evil.example/p/1", qty: 3 });
    expect(droppedUrl).toBe(true);
    expect(draft.url).toBe("");
  });

  test("a quantity out of range starts at 1", () => {
    for (const qty of [0, -2, 1000, 2.5, Number.NaN]) {
      expect(reviewDraft({ url: HD, qty }).draft.quantity).toBe("1");
    }
  });

  test("the prefilled form waits for an explicit Send for approval", () => {
    const { draft } = reviewDraft({ url: HD, qty: 2 });
    const html = renderToStaticMarkup(
      <RequestForm initial={draft} onSubmit={async () => {}} onCancel={() => {}} />,
    );
    expect(html).toContain(`value="${HD_CANON}"`);
    expect(html).toContain('value="2"');
    expect(text(html)).toContain("Send for approval");
    expect(html).toMatch(/type="submit"[^>]*>Send for approval/);
  });
});

describe("the trigger", () => {
  test("is a closed button around the caller's content", () => {
    const html = renderToStaticMarkup(
      <PurchaseReview item={{ url: HD, qty: 1 }} label="Review purchase request">
        <span>Request</span>
      </PurchaseReview>,
    );
    expect(html).toContain('aria-expanded="false"');
    expect(text(html)).toBe("Request");
    expect(html).not.toContain("<form");
  });
});

describe("the form ends with its context", () => {
  const me = { workspaceId: "w1", userId: "u1" };
  const base = { openedPath: "/thread/a", path: "/thread/a", bound: me, member: me };

  test("same route, same member: stays", () => {
    expect(reviewIsStale(base)).toBe(false);
  });
  test("waiting for the overview: stays", () => {
    expect(reviewIsStale({ ...base, bound: null, member: null })).toBe(false);
  });
  test("navigating away ends it", () => {
    expect(reviewIsStale({ ...base, path: "/thread/b" })).toBe(true);
    expect(reviewIsStale({ ...base, path: "/orders" })).toBe(true);
  });
  test("another workspace ends it", () => {
    expect(reviewIsStale({ ...base, member: { ...me, workspaceId: "w2" } })).toBe(true);
  });
  test("another user ends it", () => {
    expect(reviewIsStale({ ...base, member: { ...me, userId: "u2" } })).toBe(true);
  });
});

describe("after sending", () => {
  test("links to the server's exact order id", () => {
    expect(orderHref("k57abc_123")).toBe("/orders#order=k57abc_123");
    expect(orderHref("a b&c")).toBe("/orders#order=a%20b%26c");
  });

  test("the receipt says sent, not bought", () => {
    const html = renderToStaticMarkup(<SentReceipt orderId="k57abc" onDone={() => {}} />);
    const shown = text(html);
    expect(html).toContain('href="/orders#order=k57abc"');
    expect(shown).toContain("Sent for approval.");
    expect(shown).toContain("View in Orders");
    expect(shown.toLowerCase()).not.toMatch(/\b(?:purchased|ordered|bought|placed)\b/);
    expect(html).not.toContain("\u2014");
  });
});

describe("opening a card that was already sent", () => {
  for (const status of Object.keys(STATUS_META) as (keyof typeof STATUS_META)[]) {
    test(`says what became of it when it's ${status}, and asks again only once it's closed`, () => {
      const html = renderToStaticMarkup(
        <AskedBefore
          asked={{ id: "k57abc" as Asked["id"], status, buyerGone: false, quantity: 2, title: "Hammer drill" }}
          onAgain={() => {}}
          onDone={() => {}}
        />,
      );
      const shown = text(html);
      expect(shown).toStartWith("You already asked for this");
      expect(shown).toContain("2 × Hammer drill");
      expect(shown).not.toContain("Sent for approval");
      expect(html).toContain('href="/orders#order=k57abc"');
      expect(shown.includes("Ask again")).toBe(isClosed(status));
    });
  }

  test("says nobody is buying it once the buyer left the team, as Orders does", () => {
    const html = renderToStaticMarkup(
      <AskedBefore
        asked={{ id: "k57abc" as Asked["id"], status: "approved", buyerGone: true, quantity: 2, title: "Hammer drill" }}
        onAgain={() => {}}
        onDone={() => {}}
      />,
    );
    const shown = text(html);
    expect(shown).toContain("nobody is buying it anymore. An owner needs to check it.");
    expect(shown).not.toContain("waiting to be bought");
    expect(shown).not.toContain("Ask again");
  });

  test("Ask again fills the form in like last time, ready to send", () => {
    const asked = {
      id: "k57abc", status: "declined", askAgainKey: "chat_02",
      url: HD_CANON, title: "Hammer drill", quantity: 2, maxCents: 45_005, shipTo: "Store 12, 100 Main St",
    } as Asked;
    const { url, title, quantity, maxCents, shipTo } = asked;
    expect(validateDraft(draftFrom(asked))).toEqual({ ok: true, input: { url, title, quantity, maxCents, shipTo } });
    expect(validateDraft(draftFrom({ ...asked, po: "PO-7" }))).toMatchObject({ ok: true, input: { po: "PO-7" } });
  });
});
