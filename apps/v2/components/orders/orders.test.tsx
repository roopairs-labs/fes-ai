// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

import { OrderActions } from "./order-actions";
import { OrderDetail } from "./order-detail";
import { OrderRow } from "./order-row";
import {
  approverName,
  availableEvents,
  EMPTY_DRAFT,
  EMPTY_RECONCILE,
  filterCounts,
  freshRecovery,
  matchesFilter,
  newRequestKey,
  oneLine,
  parseDollars,
  readPrefill,
  readPrefillFrom,
  storeHost,
  validateDraft,
  validateReconcile,
  validateRecord,
  validateShip,
  waitingRanOut,
  type OrderStatus,
  type Viewer,
} from "./order-model";
import { ReconcilePanel } from "./reconcile-panel";
import { formOwner, rebindForm } from "./form-owner";
import { editDraft, RequestForm } from "./request-form";
import type { PurchaseOrder } from "./use-orders";

/* What purchasing promises a person: only the moves they're allowed, a
   store link that becomes a checkout step only after approval, prefill
   that fills but never sends, and copy that says plainly nothing is bought
   automatically. */

const HOME_DEPOT =
  "https://www.homedepot.com/p/Milwaukee-M18-FUEL-Hammer-Drill-2904-22/317191212";

const approver: Viewer = { userId: "user_boss", canApprove: true };
const requester: Viewer = { userId: "user_sam", canApprove: false };
const bystander: Viewer = { userId: "user_lee", canApprove: false };
const otherApprover: Viewer = { userId: "user_kim", canApprove: true };

/* What an approved row looks like: Dana (user_boss) said yes and buys it. */
const APPROVED = {
  buyerId: "user_boss",
  history: [
    { at: 1_766_000_000_000, by: "Sam Rivera", status: "requested" },
    { at: 1_766_000_100_000, by: "Dana Boss", status: "approved" },
  ],
} as Partial<PurchaseOrder>;

function order(status: OrderStatus, extra: Partial<PurchaseOrder> = {}): PurchaseOrder {
  return {
    _id: "order_1",
    _creationTime: 1_766_000_000_000,
    workspaceId: "ws_1",
    requestKey: "po_testkey1",
    requestedBy: "user_sam",
    requesterName: "Sam Rivera",
    url: HOME_DEPOT,
    title: "Hammer drill for the line crew",
    quantity: 2,
    maxCents: 45_000,
    shipTo: "Store 12, 100 Main St, Pleasanton, CA 94566",
    status,
    history: [{ at: 1_766_000_000_000, by: "Sam Rivera", status: "requested" }],
    ...extra,
  } as unknown as PurchaseOrder;
}

function text(html: string): string {
  return html.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ").trim();
}

async function noopEvent() {
  return true;
}

function actions(status: OrderStatus, viewer: Viewer, extra?: Partial<PurchaseOrder>) {
  return renderToStaticMarkup(
    <OrderActions order={order(status, extra)} viewer={viewer} busy={null} onEvent={noopEvent} />,
  );
}

describe("who can move an order", () => {
  test("approvers get every move the status allows", () => {
    expect(availableEvents(order("requested"), approver)).toEqual(["approve", "decline", "cancel"]);
    expect(availableEvents(order("approved", APPROVED), approver)).toEqual(["record", "cancel"]);
    expect(availableEvents(order("ordered"), approver)).toEqual(["ship", "deliver"]);
    expect(availableEvents(order("shipped"), approver)).toEqual(["deliver"]);
    for (const closed of ["declined", "cancelled", "delivered"] as const) {
      expect(availableEvents(order(closed), approver)).toEqual([]);
    }
  });

  test("once approved, only its buyer can record or cancel", () => {
    expect(availableEvents(order("approved", APPROVED), otherApprover)).toEqual([]);
    expect(availableEvents(order("approved"), approver)).toEqual([]);
    expect(
      availableEvents(order("approved", APPROVED), { userId: "user_boss", canApprove: false }),
    ).toEqual([]);
    expect(approverName(APPROVED.history!)).toBe("Dana Boss");
  });

  test("the person who asked can only cancel while it waits", () => {
    expect(availableEvents(order("requested"), requester)).toEqual(["cancel"]);
    expect(availableEvents(order("approved"), requester)).toEqual([]);
    expect(availableEvents(order("ordered"), requester)).toEqual([]);
  });

  test("everyone else just watches", () => {
    for (const status of ["requested", "approved", "ordered", "shipped"] as const) {
      expect(availableEvents(order(status), bystander)).toEqual([]);
    }
  });

  test("Needs approval counts every waiting order, the rest count what's loaded", () => {
    const loaded = (["approved", "ordered", "delivered", "requested"] as const).map((status) => order(status));
    expect(filterCounts(loaded, { results: Array(3), status: "Exhausted" })).toEqual({
      attention: "3",
      open: "2",
      closed: "1",
      all: "4",
    });
    for (const status of ["CanLoadMore", "LoadingMore"]) {
      expect(filterCounts(loaded, { results: Array(25), status }).attention).toBe("25+");
    }
    expect(filterCounts([], { results: [], status: "Exhausted" }).attention).toBe("0");
  });

  test("deciding every loaded request asks for the ones still waiting behind them", () => {
    expect(waitingRanOut({ results: [], status: "CanLoadMore" })).toBe(true);
    expect(waitingRanOut({ results: [order("requested")], status: "CanLoadMore" })).toBe(false);
    for (const status of ["LoadingFirstPage", "LoadingMore", "Exhausted"]) {
      expect(waitingRanOut({ results: [], status })).toBe(false);
    }
  });

  test("a lost or refunded order reads as over, with its own name and nothing left to press", () => {
    for (const [status, name] of [["lost", "Lost"], ["refunded", "Refunded"]] as const) {
      const over = order(status, {
        ...APPROVED,
        orderNumber: "WM-5582",
        totalCents: 4_125,
        history: [...APPROVED.history!, { at: 1_766_000_300_000, by: "Dana Boss", status }],
      });
      expect(matchesFilter(status, "closed")).toBe(true);
      expect(matchesFilter(status, "open")).toBe(false);
      expect(availableEvents(over, approver)).toEqual([]);
      const row = <OrderRow order={{ ...over, buyerGone: false, abandoned: false }} now={1_766_000_400_000} onOpen={() => {}} />;
      expect(text(renderToStaticMarkup(row))).toContain(name);
      const detail = <OrderDetail order={over} viewer={approver} busy={null} onEvent={noopEvent} />;
      expect(text(renderToStaticMarkup(detail))).toContain(`${name} by Dana Boss`);
    }
  });

  test("filters split open from done", () => {
    expect(matchesFilter("requested", "attention")).toBe(true);
    expect(matchesFilter("shipped", "open")).toBe(true);
    expect(matchesFilter("delivered", "closed")).toBe(true);
    expect(matchesFilter("approved", "closed")).toBe(false);
  });
});

describe("the action panel", () => {
  test("approvers review a request without any checkout link", () => {
    const html = actions("requested", approver);
    const shown = text(html);
    expect(shown).toContain("Approve");
    expect(shown).toContain("Decline");
    expect(shown).toContain("Approving doesn't buy anything yet");
    expect(html).not.toContain('target="_blank"');
  });

  test("the requester sees a cancel and a wait, nothing else", () => {
    const shown = text(actions("requested", requester));
    expect(shown).toContain("Cancel request");
    expect(shown).toContain("Waiting on someone who can approve");
    expect(shown).not.toContain("Approve ");
  });

  test("a bystander can't cancel someone else's request", () => {
    expect(text(actions("requested", bystander))).not.toContain("Cancel");
  });

  test("approval unlocks manual checkout for the buyer, clearly not automatic", () => {
    const html = actions("approved", approver, APPROVED);
    const shown = text(html);
    expect(shown).toContain("Open on Home Depot");
    expect(shown).toContain("Not automatic checkout.");
    expect(shown).toContain("Record order");
    expect(html).toContain(`href="${HOME_DEPOT}"`);
    expect(html).toContain('rel="noopener noreferrer"');
    expect(shown).toContain("You're the buyer");
  });

  test("the buyer must confirm nothing was placed before cancelling", () => {
    const html = actions("approved", approver, APPROVED);
    expect(text(html)).toContain("I haven't placed an order for this on Home Depot.");
    expect(html).toMatch(/<button[^>]*disabled[^>]*>Cancel request<\/button>/);
  });

  test("other approvers see who's buying and are told not to order it", () => {
    const html = actions("approved", otherApprover, APPROVED);
    const shown = text(html);
    expect(shown).toContain("Dana Boss is buying this.");
    expect(shown).toContain("Don't order it yourself");
    expect(html).not.toContain("Open on");
    expect(html).not.toContain("Record order");
    expect(html).not.toContain("Cancel");
  });

  test("non-approvers never get the checkout step", () => {
    const html = actions("approved", requester, APPROVED);
    expect(text(html)).toContain("Approved. Dana Boss is buying it");
    expect(html).not.toContain("Open on");
  });

  test("ordered offers tracking or delivery, shipped offers delivery", () => {
    expect(text(actions("ordered", approver))).toContain("Mark shipped");
    expect(text(actions("ordered", approver))).toContain("Already delivered");
    expect(text(actions("shipped", approver))).toContain("Mark delivered");
    expect(actions("delivered", approver)).toBe("");
  });

  test("a busy action locks every button", () => {
    const html = renderToStaticMarkup(
      <OrderActions order={order("requested")} viewer={approver} busy="approve" onEvent={noopEvent} />,
    );
    expect(html).not.toMatch(/<button(?![^>]*disabled)[^>]*>/);
  });
});

describe("the detail", () => {
  test("shows receipt, tracking and the full history by name", () => {
    const shown = text(
      renderToStaticMarkup(
        <OrderDetail
          order={order("shipped", {
            orderNumber: "WM-55821",
            totalCents: 41_250,
            carrier: "UPS",
            trackingNumber: "1Z999AA10123456784",
            history: [
              { at: 1_766_000_000_000, by: "Sam Rivera", status: "requested" },
              { at: 1_766_000_100_000, by: "Dana Boss", status: "approved" },
              { at: 1_766_000_200_000, by: "Dana Boss", status: "ordered" },
              { at: 1_766_000_300_000, by: "Dana Boss", status: "shipped" },
            ],
          })}
          viewer={approver}
          busy={null}
          onEvent={noopEvent}
        />,
      ),
    );
    expect(shown).toContain("WM-55821");
    expect(shown).toContain("$412.50");
    expect(shown).toContain("1Z999AA10123456784");
    expect(shown).toContain("Approved by Dana Boss");
    expect(shown).toContain("Requested by Sam Rivera");
  });
});

describe("prefill", () => {
  test("a supported link fills the form, canonical and untracked", () => {
    const prefill = readPrefill(
      `?url=${encodeURIComponent(`${HOME_DEPOT}?utm_source=chat`)}&qty=3&title=Drill`,
    );
    expect(prefill).toEqual({ url: HOME_DEPOT, title: "Drill", quantity: "3", rejectedUrl: false });
  });

  test("the slug names the item when no title is given", () => {
    expect(readPrefill(`?url=${encodeURIComponent(HOME_DEPOT)}`)?.title).toContain("Milwaukee");
  });

  test("an unsupported link is dropped, never shown", () => {
    const prefill = readPrefill(`?url=${encodeURIComponent("https://evil.example/p/1")}&qty=0`);
    expect(prefill).toEqual({ url: "", title: "", quantity: "", rejectedUrl: true });
  });

  test("control characters are stripped from titles", () => {
    expect(readPrefill("?title=Gasket%E2%80%AE%0Akit")?.title).toBe("Gasket kit");
  });

  test("the hash works like the query, and wins", () => {
    const fromHash = readPrefillFrom({
      search: "?title=Old",
      hash: `#url=${encodeURIComponent(HOME_DEPOT)}&qty=2&title=New`,
    });
    expect(fromHash).toEqual({ url: HOME_DEPOT, title: "New", quantity: "2", rejectedUrl: false });
    expect(readPrefillFrom({ search: "?title=Old", hash: "" })?.title).toBe("Old");
    expect(readPrefillFrom({ search: "", hash: "#section" })).toBeNull();
  });

  test("no params, no prefill", () => {
    expect(readPrefill("?foo=bar")).toBeNull();
  });

  test("the form shows prefilled values and waits for a person to send it", () => {
    const html = renderToStaticMarkup(
      <RequestForm
        initial={{ ...EMPTY_DRAFT, url: HOME_DEPOT, title: "Drill", quantity: "3" }}
        onSubmit={async () => {
          throw new Error("must not submit on render");
        }}
        onCancel={() => {}}
      />,
    );
    const shown = text(html);
    expect(html).toContain(`value="${HOME_DEPOT}"`);
    expect(html).toContain('value="Drill"');
    expect(html).toContain('value="3"');
    expect(shown).toContain("Send for approval");
    expect(shown).toContain("Home Depot, Lowe's, Amazon or Grainger");
    expect(shown).toContain("Not automatic checkout.");
  });

  test("a dropped link explains itself", () => {
    const shown = text(
      renderToStaticMarkup(
        <RequestForm initial={EMPTY_DRAFT} droppedUrl onSubmit={async () => {}} onCancel={() => {}} />,
      ),
    );
    expect(shown).toContain("That link isn't from Home Depot");
  });
});

describe("validation", () => {
  const good = {
    ...EMPTY_DRAFT,
    url: HOME_DEPOT,
    title: "Drill",
    quantity: "2",
    maxPrice: "$1,250.5",
    shipTo: "Store 12",
  };

  test("a complete draft becomes server input", () => {
    const result = validateDraft(good);
    expect(result).toEqual({
      ok: true,
      input: { url: HOME_DEPOT, title: "Drill", quantity: 2, maxCents: 125_050, shipTo: "Store 12" },
    });
  });

  test("a multi-line destination becomes one line", () => {
    expect(oneLine("Store 12,\n 100  Main St\r\n\nPleasanton, CA 94566 ")).toBe(
      "Store 12, 100 Main St, Pleasanton, CA 94566",
    );
    const result = validateDraft({ ...good, shipTo: "Store 12\n100 Main St" });
    expect(result.ok && result.input.shipTo).toBe("Store 12, 100 Main St");
  });

  test("every bad field gets its own message", () => {
    const result = validateDraft({ ...EMPTY_DRAFT, url: "https://example.com/x", quantity: "1000" });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(Object.keys(result.errors).sort()).toEqual(["maxPrice", "quantity", "shipTo", "title", "url"]);
    }
  });

  test("money parses cents exactly and refuses junk", () => {
    expect(parseDollars("249.99")).toBe(24_999);
    expect(parseDollars("$1,000")).toBe(100_000);
    expect(parseDollars("1.999")).toBeNull();
    expect(parseDollars("-5")).toBeNull();
    expect(parseDollars("abc")).toBeNull();
    expect(parseDollars(" $12,345.6 ")).toBe(1_234_560);
    for (const bad of ["1,25", "12,34,567", "1,0000", ",100", "1 000", "$ 12", "12.", ".5", "1,000.5.0", "$$5", ""]) {
      expect(parseDollars(bad)).toBeNull();
    }
  });

  test("recorded totals can't pass the request's limit", () => {
    expect(validateRecord({ orderNumber: "A1", total: "450" }, 45_000)).toEqual({
      ok: true,
      orderNumber: "A1",
      totalCents: 45_000,
    });
    expect(validateRecord({ orderNumber: "A1", total: "450.01" }, 45_000).ok).toBe(false);
    expect(validateRecord({ orderNumber: " ", total: "10" }, 45_000).ok).toBe(false);
    expect(validateRecord({ orderNumber: "A1", total: "" }, 45_000).ok).toBe(false);
  });

  test("an over-limit total never tells someone who already paid to cancel or reorder", () => {
    const result = validateRecord({ orderNumber: "A1", total: "450.01" }, 45_000);
    const error = result.ok ? "" : result.error;
    expect(error).toContain("$450.00 limit");
    expect(error).toContain("Not bought yet? Cancel and ask again");
    expect(error).toContain("Already paid? Don't cancel or reorder.");
    expect(error).toContain("reconcile");
    const owner = validateRecord({ orderNumber: "A1", total: "450.01" }, 45_000, true);
    const message = owner.ok ? "" : owner.error;
    expect(message).toContain('Open "Already paid over the limit?"');
    expect(message).toContain("Don't cancel or reorder");
    expect(message).not.toContain("Ask your team's owner");
  });

  test("shipping needs a carrier and a tracking number", () => {
    expect(validateShip({ carrier: "UPS", trackingNumber: "1Z" }).ok).toBe(true);
    expect(validateShip({ carrier: "", trackingNumber: "1Z" }).ok).toBe(false);
    expect(validateShip({ carrier: "UPS", trackingNumber: "" }).ok).toBe(false);
  });

  test("request keys fit the server's shape and differ each time", () => {
    const a = newRequestKey();
    expect(a).toMatch(/^[A-Za-z0-9_-]{8,72}$/);
    expect(newRequestKey()).not.toBe(a);
  });

  test("stores are named, not hosted", () => {
    expect(storeHost(HOME_DEPOT)).toBe("Home Depot");
    expect(storeHost("https://www.amazon.com/dp/B07ZPKBL9V")).toBe("Amazon");
  });
});

describe("copy", () => {
  test("no em dashes and no shop anywhere a person reads", () => {
    const pages = [
      actions("requested", approver),
      actions("approved", approver, APPROVED),
      actions("approved", otherApprover, APPROVED),
      actions("ordered", approver),
      renderToStaticMarkup(
        <RequestForm initial={EMPTY_DRAFT} onSubmit={async () => {}} onCancel={() => {}} />,
      ),
    ];
    for (const html of pages) {
      expect(html).not.toContain("\u2014");
      expect(text(html).toLowerCase()).not.toMatch(/\bshops?\b/);
    }
  });
});

describe("reconciling a stuck checkout", () => {
  const approved = () => order("approved", APPROVED);
  const settle = async () => {};
  const detail = (recovery: "abandoned" | "over_limit", viewer: Viewer = approver) =>
    renderToStaticMarkup(
      <OrderDetail
        order={approved()}
        viewer={viewer}
        busy={null}
        onEvent={noopEvent}
        recovery={recovery}
        onReconcile={settle}
      />,
    );

  test("recovery applies only when the fresh read matches the order on screen", () => {
    const shown = approved();
    expect(freshRecovery(shown, { ...shown, recovery: "abandoned" })).toBe("abandoned");
    expect(freshRecovery(shown, undefined)).toBeNull();
    expect(freshRecovery(shown, { ...shown, _id: "order_2", recovery: "abandoned" } as never)).toBeNull();
    expect(freshRecovery(order("ordered", APPROVED), { ...shown, recovery: "abandoned" })).toBeNull();
    expect(freshRecovery(shown, { ...shown, buyerId: "user_kim", recovery: "abandoned" })).toBeNull();
    expect(
      freshRecovery(shown, {
        ...shown,
        history: [...shown.history, { at: 1, by: "Dana Boss", status: "approved" }],
        recovery: "over_limit",
      }),
    ).toBeNull();
  });

  test("nothing closes or records until someone confirmed with the buyer or store", () => {
    const draft = { ...EMPTY_RECONCILE, outcome: "not_placed" as const };
    expect(validateReconcile(draft, "abandoned", 45_000).ok).toBe(false);
    expect(validateReconcile({ ...draft, confirmed: true }, "abandoned", 45_000)).toEqual({
      ok: true,
      resolution: { kind: "not_placed", confirmed: true },
      overage: false,
    });
    expect(validateReconcile({ ...EMPTY_RECONCILE, confirmed: true }, "abandoned", 45_000).ok).toBe(false);
  });

  test("zero requires an explicit total and a store receipt, not an empty form", () => {
    const receipt = { orderNumber: "A1", total: "$0.00" };
    expect(validateRecord(receipt, 45_000)).toEqual({ ok: true, orderNumber: "A1", totalCents: 0 });
    expect(validateRecord({ ...receipt, orderNumber: " " }, 45_000).ok).toBe(false);
    const paid = { ...receipt, confirmed: true, outcome: "paid" as const };
    expect(validateReconcile(paid, "abandoned", 45_000)).toEqual({
      ok: true,
      resolution: { kind: "paid", confirmed: true, orderNumber: "A1", totalCents: 0 },
      overage: false,
    });
    expect(validateReconcile(paid, "over_limit", 45_000).ok).toBe(false);
  });

  test("a paid abandoned checkout needs a real receipt and flags overages", () => {
    const paid = { ...EMPTY_RECONCILE, confirmed: true, outcome: "paid" as const };
    expect(validateReconcile({ ...paid, total: "10" }, "abandoned", 45_000).ok).toBe(false);
    for (const total of ["", "1,25", "-5", "1000000.01"]) {
      expect(validateReconcile({ ...paid, orderNumber: "A1", total }, "abandoned", 45_000).ok).toBe(false);
    }
    expect(validateReconcile({ ...paid, orderNumber: " A1 ", total: "450" }, "abandoned", 45_000)).toEqual({
      ok: true,
      resolution: { kind: "paid", confirmed: true, orderNumber: "A1", totalCents: 45_000 },
      overage: false,
    });
    const over = validateReconcile({ ...paid, orderNumber: "A1", total: "500" }, "abandoned", 45_000);
    expect(over.ok && over.overage).toBe(true);
  });

  test("over limit only ever records a receipt paid above the limit", () => {
    const draft = { ...EMPTY_RECONCILE, confirmed: true, outcome: "not_placed" as const, orderNumber: "A1" };
    expect(validateReconcile({ ...draft, total: "450" }, "over_limit", 45_000).ok).toBe(false);
    const over = validateReconcile({ ...draft, total: "450.01" }, "over_limit", 45_000);
    expect(over.ok && over.resolution.kind).toBe("paid");
  });

  test("abandoned shows no way to the store and no stale buyer", () => {
    for (const viewer of [approver, otherApprover]) {
      const html = detail("abandoned", viewer);
      const shown = text(html);
      expect(html).not.toContain(`href="${HOME_DEPOT}"`);
      expect(html).not.toContain("target=\"_blank\"");
      expect(shown).not.toContain("Open on");
      expect(shown).not.toMatch(/is buying|You.re the buyer|Buyer/);
      expect(shown).toContain("Reconcile checkout");
      expect(shown).toContain("I confirmed what happened with the buyer or the store.");
      expect(shown).toContain("Nothing was placed");
      expect(shown).toContain("I have the receipt");
    }
  });

  test("over limit keeps the buyer's controls and tucks the exception away", () => {
    const shown = text(detail("over_limit"));
    expect(shown).toContain("You're the buyer");
    expect(shown).toContain("Record order");
    expect(detail("over_limit")).toContain("<details");
    const exception = text(
      renderToStaticMarkup(
        <ReconcilePanel order={approved()} recovery="over_limit" busy={null} onReconcile={settle} />,
      ),
    );
    expect(exception).toContain("Already paid over the limit?");
    expect(exception).toContain("Record receipt");
    expect(exception).not.toMatch(/Nothing was placed|Close request|Cancel/);
  });

  test("everyone else reads that nobody is buying it, with nothing to settle", () => {
    const formerBuyer = { userId: "user_boss", canApprove: false };
    for (const viewer of [otherApprover, requester, bystander, formerBuyer]) {
      const html = renderToStaticMarkup(
        <OrderDetail order={approved()} viewer={viewer} busy={null} onEvent={noopEvent} buyerGone onReconcile={settle} />,
      );
      const shown = text(html);
      expect(html).not.toContain(`href="${HOME_DEPOT}"`);
      expect(shown).toContain("Nobody is buying this anymore.");
      expect(shown).toContain("an owner needs to check what happened before anyone buys it");
      expect(shown).not.toMatch(/is buying (this\.|it)|Buyer|Reconcile|Open on/);
    }
    const row = text(
      renderToStaticMarkup(
        <OrderRow
          order={{ ...approved(), buyerGone: true, abandoned: false }}
          now={1_766_000_200_000}
          onOpen={() => {}}
        />,
      ),
    );
    expect(row).toContain("Nobody is buying this anymore. An owner needs to check it.");
    expect(row).not.toContain("Dana Boss");
  });

  test("the list tells an owner a checkout was abandoned without opening it", () => {
    const row = (status: OrderStatus, abandoned: boolean) =>
      text(
        renderToStaticMarkup(
          <OrderRow order={{ ...order(status, APPROVED), buyerGone: abandoned, abandoned }} now={1_766_000_200_000} onOpen={() => {}} />,
        ),
      );
    const flagged = row("approved", true);
    expect(flagged).toContain("Hammer drill for the line crew");
    expect(flagged).toContain("Buyer no longer assigned. Check whether the order was placed.");
    expect(flagged).toContain("Up to $450.00");
    expect(flagged).toContain("Approved");
    expect(flagged).not.toMatch(/is buying|Cancelled|Paid|reorder|order again|buy it again/i);

    const usual = row("approved", false);
    expect(usual).toContain("Dana Boss is buying this");
    expect(usual).not.toContain("no longer assigned");
    expect(row("ordered", true)).not.toContain("no longer assigned");
  });

  test("reconciled steps are labelled in the history", () => {
    const shown = text(
      renderToStaticMarkup(
        <OrderDetail
          order={order("cancelled", {
            history: [
              { at: 1_766_000_000_000, by: "Sam Rivera", status: "requested" },
              { at: 1_766_000_100_000, by: "Dana Boss", status: "approved" },
              { at: 1_766_000_200_000, by: "Olive Owner", status: "cancelled", reconciled: true },
            ],
          })}
          viewer={approver}
          busy={null}
          onEvent={noopEvent}
        />,
      ),
    );
    expect(shown).toContain("Cancelled by Olive Owner Reconciled");
  });
});

/* The panel's own render step: rebind, and close whatever was open when the
   owner changes. Each step is one overview answer plus the sign-in state. */
type Seen = { overview?: { workspaceId: string; userId: string }; signedOut?: boolean };

function replay(steps: Seen[], formOpen = true) {
  let bound: string | null = null;
  let open = formOpen;
  const trail: boolean[] = [];
  for (const step of steps) {
    const next = rebindForm(bound, formOwner(step.overview), step.signedOut ?? false);
    if (next.bound !== bound) {
      if (next.close) open = false;
      bound = next.bound;
    }
    trail.push(open);
  }
  return trail;
}

describe("an unsent request on a shared tablet", () => {
  const ann = { workspaceId: "ws_1", userId: "user_ann" };
  const ben = { workspaceId: "ws_1", userId: "user_ben" };

  test("signing out closes Ann's form, so Ben signing in on the same team never sees it", () => {
    expect(replay([{ overview: ann }, { signedOut: true }, {}, { overview: ben }])).toEqual([
      true,
      false,
      false,
      false,
    ]);
  });

  test("a direct switch to someone else on the same team closes it", () => {
    expect(replay([{ overview: ann }, { overview: ben }])).toEqual([true, false]);
  });

  test("a workspace switch still closes it", () => {
    expect(replay([{ overview: ann }, { overview: { ...ann, workspaceId: "ws_2" } }])).toEqual([true, false]);
  });

  test("a query that is only loading keeps the draft", () => {
    expect(replay([{ overview: ann }, {}, {}, { overview: ann }])).toEqual([true, true, true, true]);
  });

  test("a chat handoff that lands before sign-in waits for whoever signs in", () => {
    expect(replay([{ signedOut: true }, {}, { overview: ann }, { overview: ann }])).toEqual([
      true,
      true,
      true,
      true,
    ]);
  });
});

describe("a request that is sending", () => {
  test("its fields hold still until the answer comes back", () => {
    const draft = { ...EMPTY_DRAFT, url: HOME_DEPOT, title: "Drill" };
    expect(editDraft(draft, "title", "Drill bits", true)).toBe(draft);
    expect(editDraft(draft, "title", "Drill bits", false)).toEqual({ ...draft, title: "Drill bits" });
  });

  test("an idle form is editable", () => {
    const html = renderToStaticMarkup(
      <RequestForm initial={EMPTY_DRAFT} onSubmit={async () => {}} onCancel={() => {}} />,
    );
    expect(html).not.toContain("readOnly");
    expect(html).not.toContain("readonly");
  });
});
