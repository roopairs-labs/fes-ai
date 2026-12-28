// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { afterEach, beforeEach, describe, expect, jest, test } from "bun:test";
import { readFileSync } from "node:fs";
import { act } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { mountInTest } from "@/components/team/mount-in-test";
import { EMPTY_DRAFT, type RequestDraft } from "./order-model";
import { RequestForm } from "./request-form";
import {
  afterConfirmation,
  dropTyped,
  forgetSends,
  keepTyped,
  newSession,
  openRequest,
  pickUp,
  retryInterrupted,
  showingForm,
  trackSend,
} from "./request-session";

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

const HANDOFF = { url: "https://www.lowes.com/pd/thing/1000123456", title: "Gasket", quantity: "1", rejectedUrl: false };

describe("a request that isn't filed yet", () => {
  const refuse = async (key: string, error: unknown = new Error("Server Error")) => {
    const send = deferred();
    trackSend(ANN, key, DRILL, send.promise);
    send.reject(error);
    await settle();
    return error;
  };

  test("a refused send comes back with its details, its key and the reason", async () => {
    const reason = await refuse("po_refused0001");
    expect(openRequest(ANN)).toMatchObject({ requestKey: "po_refused0001", draft: DRILL, refused: reason });

    const again = deferred();
    trackSend(ANN, "po_refused0001", { ...DRILL, quantity: "3" }, again.promise);
    expect(openRequest(ANN).pending).toBeDefined();
    expect(openRequest(ANN).refused).toBeUndefined();
    again.resolve("order_1");
    await settle();
    expect(openRequest(ANN).draft).toEqual(EMPTY_DRAFT);
  });

  test("what was typed comes back until Cancel, the last one first", () => {
    const [older, form] = [newSession(), newSession()];
    keepTyped(ANN, older, DRILL);
    keepTyped(ANN, form, { ...DRILL, title: "Gas" });
    keepTyped(ANN, form, { ...DRILL, title: "Gasket" });
    expect(openRequest(ANN)).toMatchObject({ requestKey: form.requestKey, draft: { title: "Gasket" } });
    expect(openRequest(BEN).draft).toEqual(EMPTY_DRAFT);

    dropTyped(ANN, form.requestKey);
    expect(openRequest(ANN).requestKey).toBe(older.requestKey);
    dropTyped(ANN, older.requestKey);
    expect(openRequest(ANN).draft).toEqual(EMPTY_DRAFT);
  });

  test("a refusal comes first, even after typing in another one since", async () => {
    await refuse("po_refused0002");
    const form = newSession();
    keepTyped(ANN, form, { ...DRILL, title: "Gasket" });
    expect(openRequest(ANN).requestKey).toBe("po_refused0002");
    dropTyped(ANN, "po_refused0002");
    expect(openRequest(ANN).requestKey).toBe(form.requestKey);
    forgetSends(ANN);
  });

  test("neither Cancel nor a late edit touches a send on its way", () => {
    const form = newSession();
    trackSend(ANN, form.requestKey, DRILL, deferred().promise);
    keepTyped(ANN, form, EMPTY_DRAFT);
    dropTyped(ANN, form.requestKey);
    expect(openRequest(ANN)).toMatchObject({ requestKey: form.requestKey, draft: DRILL });
    expect(openRequest(ANN).pending).toBeDefined();
    forgetSends(ANN);
  });

  test("a product linked from a chat gets its own form, and the typed one is still there after it", () => {
    const form = newSession();
    keepTyped(ANN, form, DRILL);
    const linked = openRequest(ANN, HANDOFF);
    expect(linked.draft.title).toBe("Gasket");
    expect(linked.requestKey).not.toBe(form.requestKey);
    expect(openRequest(ANN).draft).toEqual(DRILL);
    forgetSends(ANN);
  });

  test("a link to a product someone already started on goes on with that request", async () => {
    const form = openRequest(ANN, HANDOFF);
    keepTyped(ANN, form, { ...form.draft, maxPrice: "40", shipTo: "Store 12" });
    const relinked = { ...HANDOFF, url: "https://www.lowes.com/pd/1000123456" };
    const again = openRequest(ANN, relinked);
    expect(again).toMatchObject({ requestKey: form.requestKey, draft: { maxPrice: "40", shipTo: "Store 12" } });

    const send = deferred();
    trackSend(ANN, again.requestKey, again.draft, send.promise);
    const reason = new Error("Server Error");
    send.reject(reason);
    await settle();
    expect(openRequest(ANN, relinked)).toMatchObject({ requestKey: form.requestKey, refused: reason });
    forgetSends(ANN);
  });

  test("a link for another quantity opens with that one, and the rest of what was typed", () => {
    const form = openRequest(ANN, { ...HANDOFF, quantity: "3" });
    keepTyped(ANN, form, { ...form.draft, maxPrice: "40" });
    const five = openRequest(ANN, { ...HANDOFF, quantity: "5" });
    expect(five).toMatchObject({ requestKey: form.requestKey, draft: { quantity: "5", maxPrice: "40" } });

    trackSend(ANN, "po_otherfirst0", DRILL, deferred().promise);
    expect(openRequest(ANN, { ...HANDOFF, quantity: "5" }).another?.draft.quantity).toBe("5");
    forgetSends(ANN);
  });

  test("the same link again, or one that names no quantity, leaves the typed quantity alone", () => {
    const form = openRequest(ANN, HANDOFF);
    keepTyped(ANN, form, { ...form.draft, quantity: "3" });
    expect(openRequest(ANN, HANDOFF).draft.quantity).toBe("3");
    expect(openRequest(ANN, { ...HANDOFF, quantity: "" }).draft.quantity).toBe("3");
    forgetSends(ANN);
  });

  test("a product that waited behind a form isn't offered again once it's filed on its own", async () => {
    const drill = { ...DRILL, rejectedUrl: false };
    const first = deferred();
    trackSend(ANN, "po_behind00001", DRILL, first.promise);
    const form = openRequest(ANN, HANDOFF);
    first.reject(new Error("Server Error"));
    await settle();
    keepTyped(ANN, { ...form, pending: undefined }, DRILL);

    const gasket = openRequest(ANN, HANDOFF);
    const second = deferred();
    trackSend(ANN, gasket.requestKey, { ...gasket.draft, maxPrice: "40" }, second.promise);
    second.resolve("order_gasket");
    await settle();

    const again = openRequest(ANN, drill);
    expect(again.requestKey).toBe("po_behind00001");
    expect(afterConfirmation(again, "po_behind00001")).toBeNull();
    forgetSends(ANN);
  });

  test("with another product on its way, the one already started on waits behind it", async () => {
    const form = openRequest(ANN, HANDOFF);
    keepTyped(ANN, form, { ...form.draft, maxPrice: "40" });
    const send = deferred();
    trackSend(ANN, "po_otherfirst1", DRILL, send.promise);
    const waiting = openRequest(ANN, HANDOFF);
    expect(waiting.requestKey).toBe("po_otherfirst1");
    send.resolve("order_1");
    await settle();
    expect(afterConfirmation(waiting, "po_otherfirst1")).toMatchObject({
      requestKey: form.requestKey,
      draft: { maxPrice: "40" },
    });
    forgetSends(ANN);
  });

  test("a refusal that arrives after signing out is neither remembered nor told", async () => {
    const send = deferred();
    const told: string[] = [];
    trackSend(ANN, "po_signedout01", DRILL, send.promise, (outcome) => told.push(outcome));
    forgetSends(ANN);
    send.reject(new Error("Not signed in"));
    await settle();
    expect(openRequest(ANN).draft).toEqual(EMPTY_DRAFT);
    expect(told).toEqual([]);
  });

  test("whoever starts a request next on a shared tablet clears what the last person left", () => {
    keepTyped(ANN, newSession(), DRILL);
    keepTyped(BEN, newSession(), { ...DRILL, title: "Door gasket" });
    expect(openRequest(BEN).draft.title).toBe("Door gasket");
    expect(openRequest(ANN).draft).toEqual(EMPTY_DRAFT);
    forgetSends(BEN);
  });

  test("how it went is told once, unless its own form is there to show it", async () => {
    const told: string[] = [];
    const send = async (key: string, settleIt: (sent: ReturnType<typeof deferred>) => void) => {
      const sent = deferred();
      trackSend(ANN, key, DRILL, sent.promise, (outcome) => told.push(`${key} ${outcome}`));
      settleIt(sent);
      await settle();
    };
    await send("po_away000001", (sent) => sent.resolve("order_1"));
    await send("po_away000002", (sent) => sent.reject(new Error("Server Error")));
    expect(told).toEqual(["po_away000001 sent", "po_away000002 refused"]);

    const closed = showingForm("po_away000002");
    await send("po_away000002", (sent) => sent.reject(new Error("Server Error")));
    expect(told).toHaveLength(2);
    await send("po_away000003", (sent) => sent.resolve("order_3"));
    expect(told.at(-1)).toBe("po_away000003 sent");
    closed();
    await send("po_away000002", (sent) => sent.resolve("order_2"));
    expect(told.at(-1)).toBe("po_away000002 sent");
  });

  test("a retry keeps its key, and what was typed into it", () => {
    const check = { ...newSession(HANDOFF), interruptedKey: "po_interrupt02" };
    const retry = retryInterrupted(check, ANN);
    expect(retry.draft).toEqual(EMPTY_DRAFT);
    keepTyped(ANN, retry, DRILL);
    expect(retryInterrupted(check, ANN)).toEqual({ ...retry, draft: DRILL });
    expect(openRequest(ANN)).toMatchObject({ requestKey: "po_interrupt02", retrying: true, draft: DRILL });
    forgetSends(ANN);
  });
});

describe("a chat handoff while a send is waiting", () => {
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

  test("a link to the product that's on its way doesn't ask for it again once it lands", () => {
    trackSend(ANN, "po_sameitem001", { ...DRILL, url: HANDOFF.url }, deferred().promise);
    const form = openRequest(ANN, HANDOFF);
    expect(form.requestKey).toBe("po_sameitem001");
    expect(afterConfirmation(form, "po_sameitem001")).toBeNull();
    // Another one on purpose still starts with the product filled in.
    expect(form.another?.draft.url).toBe(HANDOFF.url);
    expect(form.another?.requestKey).not.toBe("po_sameitem001");
    forgetSends(ANN);
  });

  test("with two on their way, a link to the first one's product shows that send, and asks for nothing more", async () => {
    const [gasket, drill] = [deferred(), deferred()];
    trackSend(ANN, "po_twosends001", { ...DRILL, url: HANDOFF.url }, gasket.promise);
    trackSend(ANN, "po_twosends002", DRILL, drill.promise);
    const form = openRequest(ANN, HANDOFF);
    expect(form.requestKey).toBe("po_twosends001");
    gasket.resolve("order_1");
    drill.resolve("order_2");
    await settle();
    expect(afterConfirmation(form, "po_twosends001")).toBeNull();
    expect(openRequest(ANN).draft).toEqual(EMPTY_DRAFT);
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

  test("says why it was refused, in words for people, and can be edited and sent again", () => {
    const html = renderToStaticMarkup(
      <RequestForm
        initial={DRILL}
        refused={new Error("[CONVEX M(procurement:request)] Server Error")}
        onSubmit={noop}
        onCancel={() => {}}
      />,
    );
    const shown = text(html);
    expect(shown).toContain("Couldn't send that request. Try again.");
    expect(shown).not.toContain("CONVEX");
    expect(shown).toContain("Send for approval");
    expect(html).not.toMatch(/readonly/i);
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
    const close = buttons.find((button) => button.includes("Close"));
    const send = buttons.find((button) => button.includes('type="submit"'));
    expect(close).toBeDefined();
    expect(close).not.toContain('disabled=""');
    // Nothing here calls the request back, so no button says it does.
    expect(html).not.toContain("Cancel");
    expect(send).toContain('disabled=""');
  });
});

describe("a send that takes a while", () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  const sending = async (onSlow?: () => void) => {
    const form = await mountInTest(
      <RequestForm initial={DRILL} onSubmit={() => new Promise(() => {})} onCancel={() => {}} onSlow={onSlow} />,
    );
    Object.assign(HTMLElement.prototype, { scrollIntoView() {} });
    await form.submit("Send for approval");
    await act(async () => jest.advanceTimersByTime(60_000));
    const shown = form.text();
    await form.unmount();
    return shown;
  };

  test("the form says that it can be closed", async () => {
    let slow = 0;
    const shown = await sending(() => (slow += 1));
    expect(shown).toContain("Your request is still sending");
    expect(shown).toContain("You can close this");
    expect(slow).toBe(1);
  });

  test("not in a chat, where closing it loses the draft and nothing tells how the send went", async () => {
    const shown = await sending();
    expect(shown).not.toContain("You can close this");
    expect(shown).toContain("Cancel");
  });
});

test("a form tells once that it was sent, also when a link hands it its own send", async () => {
  const send = deferred();
  const sent = send.promise.then(() => undefined);
  let told = 0;
  const form = (pending?: Promise<void>) => (
    <RequestForm initial={DRILL} pending={pending} onSubmit={() => sent} onCancel={() => {}} onSent={() => (told += 1)} />
  );
  const page = await mountInTest(form());
  await page.submit("Send for approval");
  await page.render(form(sent));
  await act(async () => send.resolve("order_1"));
  await page.unmount();
  expect(told).toBe(1);
});

test("waiting sends and drafts live in memory only, never in browser storage", () => {
  for (const file of ["./request-session.ts", "./request-form.tsx"]) {
    const source = readFileSync(new URL(file, import.meta.url), "utf8");
    expect(source).not.toMatch(/localStorage|sessionStorage|indexedDB|document\.cookie/);
  }
});
