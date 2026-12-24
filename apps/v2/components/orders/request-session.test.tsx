// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";

import { EMPTY_DRAFT, type RequestDraft } from "./order-model";
import { RequestForm } from "./request-form";
import { afterConfirmation, forgetSends, newSession, openRequest, pickUp, trackSend } from "./request-session";

/* An uncertain send: Convex holds the mutation while offline and delivers
   it once later, but the form can close first. New request must pick that
   send back up (same key, same details) instead of minting a second copy,
   and must still let someone file a real second request on purpose. */

const ANN = "ws_1:user_ann";
const BEN = "ws_1:user_ben";

const DRILL: RequestDraft = {
  ...EMPTY_DRAFT,
  url: "https://www.homedepot.com/p/Milwaukee-M18-FUEL-Hammer-Drill-2904-22/317191212",
  title: "Hammer drill",
  quantity: "2",
  maxPrice: "450",
  shipTo: "Store 12, 100 Main St, Pleasanton, CA 94566",
};

function deferred() {
  let resolve!: (value: unknown) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<unknown>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

function text(html: string): string {
  return html.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ").trim();
}

describe("a send still waiting for an answer", () => {
  test("New request reopens it with the same key and details, even after Orders remounts", () => {
    const send = deferred();
    trackSend(ANN, "po_waiting0001", DRILL, send.promise);
    const reopened = openRequest(ANN);
    expect(reopened.requestKey).toBe("po_waiting0001");
    expect(reopened.draft).toEqual(DRILL);
    expect(reopened.pending).toBeDefined();
    forgetSends(ANN);
  });

  test("once it lands, the next New request is a fresh form, so an identical reorder files on its own", async () => {
    const send = deferred();
    trackSend(ANN, "po_landed00001", DRILL, send.promise);
    send.resolve("order_1");
    await settle();
    const next = openRequest(ANN);
    expect(next.pending).toBeUndefined();
    expect(next.requestKey).not.toBe("po_landed00001");
    expect(next.draft).toEqual(EMPTY_DRAFT);
  });

  test("a failed send is forgotten too, and a reopened form hears the failure", async () => {
    const send = deferred();
    trackSend(ANN, "po_failed00001", DRILL, send.promise);
    const reopened = openRequest(ANN);
    send.reject(new Error("Workspace changed. Reopen Orders."));
    await expect(reopened.pending!).rejects.toThrow("Workspace changed");
    await settle();
    expect(openRequest(ANN).pending).toBeUndefined();
  });

  test("nobody else sees it: not a teammate on the same tablet, not the same person on another team", () => {
    const send = deferred();
    trackSend(ANN, "po_private0001", DRILL, send.promise);
    for (const other of [BEN, "ws_2:user_ann", null]) {
      const form = openRequest(other);
      expect(form.pending).toBeUndefined();
      expect(form.requestKey).not.toBe("po_private0001");
      expect(form.draft).toEqual(EMPTY_DRAFT);
    }
    forgetSends(ANN);
  });

  test("signing out forgets it", () => {
    trackSend(ANN, "po_signout0001", DRILL, deferred().promise);
    forgetSends(ANN);
    expect(openRequest(ANN).pending).toBeUndefined();
  });

  test("Start another gets a new key while the first keeps waiting, and both resurface in turn", async () => {
    const first = deferred();
    trackSend(ANN, "po_first000001", DRILL, first.promise);
    const another = newSession();
    expect(another.requestKey).not.toBe("po_first000001");
    expect(another.pending).toBeUndefined();

    const second = deferred();
    trackSend(ANN, another.requestKey, { ...DRILL, quantity: "5" }, second.promise);
    expect(openRequest(ANN).requestKey).toBe(another.requestKey);
    second.resolve("order_2");
    await settle();
    expect(openRequest(ANN).requestKey).toBe("po_first000001");
    first.resolve("order_1");
    await settle();
    expect(openRequest(ANN).pending).toBeUndefined();
  });
});

describe("a chat handoff while a send is waiting", () => {
  const HANDOFF = { url: "https://www.lowes.com/pd/thing/1000123456", title: "Gasket", quantity: "1", rejectedUrl: false };

  test("confirming the first send keeps the second product editable, never sent or dismissed", async () => {
    const send = deferred();
    const key = "po_lateconfirm";
    trackSend(ANN, key, DRILL, send.promise);
    const form = openRequest(ANN, HANDOFF);
    const blank = openRequest(ANN);
    send.resolve("order_a");
    await form.pending;
    const next = afterConfirmation(form, key);
    expect(next?.draft.title).toBe("Gasket");
    expect(next?.pending).toBeUndefined();
    expect(next?.requestKey).not.toBe(key);
    expect(afterConfirmation(next, key)).toBe(next);
    expect(afterConfirmation(blank, key)).toBeNull();
    expect(afterConfirmation(null, key)).toBeNull();
  });

  test("shows the waiting send first and keeps the handoff, with its own key, behind Start another", () => {
    trackSend(ANN, "po_handoff0001", DRILL, deferred().promise);
    const form = openRequest(ANN, HANDOFF);
    expect(form.requestKey).toBe("po_handoff0001");
    expect(form.another?.draft.title).toBe("Gasket");
    expect(form.another?.requestKey).not.toBe("po_handoff0001");
    expect(form.another?.pending).toBeUndefined();
    forgetSends(ANN);
  });

  test("a handoff that landed before Orders knew who was signed in is checked once they show up", () => {
    trackSend(ANN, "po_early000001", DRILL, deferred().promise);
    const early = newSession(HANDOFF);
    expect(pickUp(early, null)).toBe(early);
    expect(pickUp(early, BEN)).toBe(early);
    const picked = pickUp(early, ANN);
    expect(picked.requestKey).toBe("po_early000001");
    expect(picked.another).toBe(early);
    expect(pickUp(picked, ANN)).toBe(picked);
    forgetSends(ANN);
  });

  test("with nothing waiting a handoff is just the handoff", () => {
    const form = openRequest(ANN, HANDOFF);
    expect(form.pending).toBeUndefined();
    expect(form.draft.title).toBe("Gasket");
  });
});

describe("a send that answers around the time someone reopens", () => {
  test("answered just before: the reopen is a fresh form", async () => {
    const send = deferred();
    trackSend(ANN, "po_justbefore1", DRILL, send.promise);
    send.resolve("order_1");
    await Promise.resolve();
    await Promise.resolve();
    expect(openRequest(ANN).pending).toBeUndefined();
  });

  test("answered just after: the reopened form hears it and closes", async () => {
    const send = deferred();
    trackSend(ANN, "po_justafter01", DRILL, send.promise);
    const reopened = openRequest(ANN);
    send.resolve("order_1");
    await expect(reopened.pending!).resolves.toBeUndefined();
  });
});

describe("the reopened form", () => {
  const noop = async () => {};

  test("shows exactly what was sent, locked, with a way to start another", () => {
    const html = renderToStaticMarkup(
      <RequestForm
        initial={DRILL}
        pending={new Promise(() => {})}
        onSubmit={noop}
        onCancel={() => {}}
        onStartAnother={() => {}}
      />,
    );
    const shown = text(html);
    expect(shown).toContain("Your last request is still sending");
    expect(shown).toContain("no need to send it again");
    expect(shown).toContain("Start another request");
    expect(shown).not.toContain("Send for approval");
    expect(html).toContain(`value="${DRILL.title}"`);
    expect(html.match(/readonly=""/gi)?.length).toBe(6);
  });

  test("a form that isn't waiting on anything is the plain editable form", () => {
    const html = renderToStaticMarkup(
      <RequestForm initial={DRILL} onSubmit={noop} onCancel={() => {}} onStartAnother={() => {}} />,
    );
    const shown = text(html);
    expect(shown).not.toContain("still sending");
    expect(shown).not.toContain("Start another request");
    expect(shown).toContain("Send for approval");
    expect(html).not.toMatch(/readonly/i);
  });

  test("while it waits it can be closed, since New request picks it back up", () => {
    const html = renderToStaticMarkup(
      <RequestForm initial={DRILL} pending={new Promise(() => {})} onSubmit={noop} onCancel={() => {}} />,
    );
    const buttons = html.match(/<button[\s\S]*?<\/button>/g) ?? [];
    const cancel = buttons.find((button) => button.includes("Cancel"));
    const send = buttons.find((button) => button.includes('type="submit"'));
    expect(cancel).toBeDefined();
    expect(cancel).not.toContain('disabled=""');
    expect(send).toContain('disabled=""');
  });
});

test("waiting sends and drafts live in memory only, never in browser storage", () => {
  for (const file of ["./request-session.ts", "./request-form.tsx"]) {
    const source = readFileSync(new URL(file, import.meta.url), "utf8");
    expect(source).not.toMatch(/localStorage|sessionStorage|indexedDB|document\.cookie/);
  }
});
