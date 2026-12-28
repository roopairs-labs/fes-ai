// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

import { ALL_MODULES } from "@/lib/module-preferences";
import type { WorkspaceModules } from "@/lib/workspace-modules";
import { formOwner, rebindForm } from "./form-owner";
import {
  clearKept,
  createKeeper,
  forgetForm,
  keepOnUnmount,
  keeperScope,
  keptForm,
  settleKeeper,
  type FormKeeper,
} from "./kept-form";
import { EMPTY_DRAFT, type RequestDraft } from "./order-model";
import { afterConfirmation, dismissRequest, failedSend, forgetSends, linkedReview, newSession, openRequest, retryInterrupted, trackSend, type RequestSession } from "./request-session";

/* A failed overview read throws into the Orders error screen and unmounts
   the panel. OrdersView, above that screen, keeps the half-typed request
   for Try again, but only for the same person in the same workspace, only
   while they stay on Orders with a grant, and never as a second copy of a
   send that was already on its way. */

const ann = { workspaceId: "ws_1", userId: "user_ann" };
const ben = { workspaceId: "ws_1", userId: "user_ben" };
const ANN = formOwner(ann)!;

const TYPED: RequestDraft = {
  ...EMPTY_DRAFT,
  url: "https://www.homedepot.com/p/Milwaukee-M18-FUEL-Hammer-Drill-2904-22/317191212",
  title: "Hammer drill",
  quantity: "2",
  maxPrice: "450",
  shipTo: "Store 12, 100 Main St, Pleasanton, CA 94566",
};

function deferred() {
  let resolve!: (value: unknown) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<unknown>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/* OrdersView's route and grant, as its effect applies them. */
const granted = (userId = "clerk_ann", workspaceId = "ws_1"): WorkspaceModules => ({
  kind: "ready", userId, workspaceId, role: "member", ...ALL_MODULES,
});

function view(keeper: FormKeeper, pathname: string, access: WorkspaceModules) {
  settleKeeper(keeper, keeperScope(pathname, access));
}

/* The panel's own steps: mount, bind on the first overview answer (restore
   when nothing is open), then the effect that clears the memory. */
type Overview = { workspaceId: string; userId: string } | undefined;

function mountPanel(keeper: FormKeeper, answers: Overview[], open: RequestSession | null = null) {
  let bound: string | null = null;
  let session = open;
  for (const overview of answers) {
    const next = rebindForm(bound, formOwner(overview), false);
    if (next.bound !== bound) {
      if (next.close) session = null;
      else if (session === null && next.bound !== null) session = keptForm(keeper, next.bound);
      bound = next.bound;
      if (bound !== null) clearKept(keeper);
    }
  }
  return { bound, session };
}

let keeper: FormKeeper;

afterEach(() => {
  forgetSends(ANN);
});

function erroredWith(open: RequestSession, draft: RequestDraft | null = TYPED) {
  keeper = createKeeper();
  view(keeper, "/orders", granted());
  keepOnUnmount(keeper, ANN, open, draft);
}

describe("an overview read that fails with a request open", () => {
  test("Try again brings back what was typed, under the same key", () => {
    const open = newSession();
    erroredWith(open);
    const { session } = mountPanel(keeper, [undefined, ann]);
    expect(session?.requestKey).toBe(open.requestKey);
    expect(session?.draft).toEqual(TYPED);
  });

  test("it comes back once, then the keeper is empty", () => {
    erroredWith(newSession());
    mountPanel(keeper, [ann]);
    expect(keptForm(keeper, ANN)).toBeNull();
    expect(mountPanel(keeper, [ann]).session).toBeNull();
  });

  test("a failure that persists keeps it until the panel verifies someone", () => {
    const open = newSession();
    erroredWith(open);
    // The remounted panel throws again before any answer: nothing binds.
    expect(mountPanel(keeper, [undefined]).session).toBeNull();
    keepOnUnmount(keeper, null, null, null);
    expect(mountPanel(keeper, [ann]).session?.requestKey).toBe(open.requestKey);
  });

  test("a teammate on the same tablet gets nothing, and the keeper empties", () => {
    erroredWith(newSession());
    expect(mountPanel(keeper, [ben]).session).toBeNull();
    expect(keptForm(keeper, ANN)).toBeNull();
  });

  test("the same person on another workspace gets nothing", () => {
    erroredWith(newSession());
    expect(mountPanel(keeper, [{ ...ann, workspaceId: "ws_2" }]).session).toBeNull();
  });

  test("an unedited handoff keeps its refused-link note, an edited one drops it", () => {
    const refused = { ...newSession(), droppedUrl: true };
    erroredWith(refused, null);
    expect(keptForm(keeper, ANN)?.droppedUrl).toBe(true);
    keepOnUnmount(keeper, ANN, refused, TYPED);
    expect(keptForm(keeper, ANN)?.droppedUrl).toBe(false);
  });

  test("the recovery check comes back as the recovery check", () => {
    erroredWith({ ...newSession(), interruptedKey: "po_interrupt01" }, null);
    expect(mountPanel(keeper, [ann]).session?.interruptedKey).toBe("po_interrupt01");
  });

  test("an error with nothing open leaves nothing kept", () => {
    erroredWith(newSession());
    keepOnUnmount(keeper, ANN, null, null);
    expect(keptForm(keeper, ANN)).toBeNull();
  });
});

describe("OrdersView drops the kept form", () => {
  test("when Orders is left while the error screen shows, so coming back opens nothing", () => {
    erroredWith(newSession());
    view(keeper, "/", granted());
    view(keeper, "/orders", granted());
    expect(mountPanel(keeper, [ann]).session).toBeNull();
  });

  test("when the grant is denied, can't be checked, or the person isn't a member", () => {
    for (const lost of [
      { ...granted(), orders: false },
      { kind: "unavailable" },
      { kind: "ineligible" },
    ] as WorkspaceModules[]) {
      erroredWith(newSession());
      view(keeper, "/orders", lost);
      view(keeper, "/orders", granted());
      expect(mountPanel(keeper, [ann]).session).toBeNull();
    }
  });

  test("when another account or workspace shows up, even before the panel can tell", () => {
    for (const other of [granted("clerk_ben"), granted("clerk_ann", "ws_2")]) {
      erroredWith(newSession());
      view(keeper, "/orders", other);
      expect(keptForm(keeper, ANN)).toBeNull();
    }
  });

  test("but not while the grant is only loading", () => {
    const open = newSession();
    erroredWith(open);
    view(keeper, "/orders", { kind: "loading" });
    view(keeper, "/orders", granted());
    expect(mountPanel(keeper, [ann]).session?.requestKey).toBe(open.requestKey);
  });

  test("a fresh OrdersView starts empty", () => {
    erroredWith(newSession());
    expect(keptForm(createKeeper(), ANN)).toBeNull();
  });
});

describe("no second copy of a send", () => {
  test("a send of the same key still waiting comes back locked, as that send", () => {
    const open = newSession();
    trackSend(ANN, open.requestKey, TYPED, deferred().promise);
    erroredWith(open);
    const back = mountPanel(keeper, [ann]).session;
    expect(back?.requestKey).toBe(open.requestKey);
    expect(back?.pending).toBeDefined();
    expect(back?.another).toBeUndefined();
  });

  test("a send refused while Orders is down comes back with the reason, and the linked product behind it", async () => {
    const another = newSession({ title: "Gasket", url: "https://www.grainger.com/product/123", quantity: "3", rejectedUrl: false });
    const open = { ...newSession(), another };
    const send = deferred();
    trackSend(ANN, open.requestKey, TYPED, send.promise);
    erroredWith(open);
    const reason = new Error("Workspace changed. Reopen Orders.");
    send.reject(reason);
    await expect(send.promise).rejects.toThrow("Workspace changed");
    const back = mountPanel(keeper, [ann]).session;
    expect(back).toMatchObject({ requestKey: open.requestKey, draft: TYPED, refused: reason, another });
    expect(back?.pending).toBeUndefined();
  });

  test("a send that landed leaves nothing to restore", async () => {
    const open = newSession();
    const send = deferred();
    trackSend(ANN, open.requestKey, TYPED, send.promise);
    erroredWith(open);
    send.resolve("order_1");
    await send.promise;
    forgetForm(keeper, ANN, open.requestKey);
    expect(mountPanel(keeper, [ann]).session).toBeNull();
  });

  test("A landing while Orders is down preserves the linked product waiting behind it", async () => {
    const a = newSession();
    const sendA = deferred();
    trackSend(ANN, a.requestKey, TYPED, sendA.promise);
    const linked = openRequest(ANN, {
      title: "Replacement fan B", url: "https://www.grainger.com/product/123", quantity: "3", rejectedUrl: false,
    });
    expect(linked.requestKey).toBe(a.requestKey);
    expect(linked.another?.handoff).toBe(true);
    erroredWith(linked, null);
    sendA.resolve("order_a");
    await sendA.promise;
    forgetForm(keeper, ANN, a.requestKey);
    forgetForm(keeper, ANN, a.requestKey);
    expect(keptForm(keeper, formOwner(ben)!)).toBeNull();
    const back = mountPanel(keeper, [undefined, ann]).session;
    expect(back).toEqual(linked.another);
    expect(back?.draft.shipTo).toBe(EMPTY_DRAFT.shipTo);
    expect(back?.pending).toBeUndefined();
  });

  test("viewing a receipt returns to the linked product, but not to an empty form", () => {
    const link = newSession({ title: "Gasket", url: "https://www.grainger.com/product/123", quantity: "3", rejectedUrl: false });
    const interruptedKey = "po_interrupted";
    expect(linkedReview({ ...link, interruptedKey })).toEqual(link);
    expect(linkedReview({ ...newSession(), interruptedKey })).toBeNull();
  });

  test("cancelling a retry returns to the check with the linked product and original receipt key", () => {
    const link = newSession({ title: "Fan B", url: "https://www.grainger.com/product/123", quantity: "3", rejectedUrl: false });
    const check = { ...link, interruptedKey: "po_first_send" };
    const retry = retryInterrupted(check);
    const back = dismissRequest({ ...retry, draft: TYPED }, retry.requestKey);
    expect(back).toEqual(check);
    expect(back?.draft.shipTo).toBe(EMPTY_DRAFT.shipTo);
    expect(retryInterrupted(back!)).toEqual(retry);
    expect(dismissRequest(back, back!.requestKey)).toBeNull();
    expect(dismissRequest(link, retry.requestKey)).toBe(link);
    expect(dismissRequest(null, retry.requestKey)).toBeNull();
  });

  test("a failed restored retry unlocks only that send and Cancel still finds the waiting product", async () => {
    const link = newSession({ title: "Filter B", url: "https://www.amazon.com/dp/B07ZPKBL9V", quantity: "3", rejectedUrl: false });
    const check = { ...link, interruptedKey: "po_first_send" };
    const retry = retryInterrupted(check);
    const send = deferred();
    trackSend(ANN, retry.requestKey, TYPED, send.promise);
    erroredWith(retry);
    const back = mountPanel(keeper, [ann]).session!;
    const pending = back.pending!;
    send.reject(new Error("offline"));
    await expect(pending).rejects.toThrow("offline");
    const editable = failedSend(back, pending);
    expect(editable?.draft).toEqual(TYPED);
    expect(editable?.pending).toBeUndefined();
    expect(dismissRequest(editable, retry.requestKey)).toEqual(check);
    const newer = { ...back, pending: new Promise<void>(() => {}) };
    expect(failedSend(newer, pending)).toBe(newer);
    expect(failedSend(link, pending)).toBe(link);
    expect(failedSend(null, pending)).toBeNull();
  });

  test("a plain retry closes normally and a pending send is not turned into a receipt check", () => {
    const retry = retryInterrupted({ ...newSession(), interruptedKey: "po_first_send" });
    expect(dismissRequest(retry, retry.requestKey)).toBeNull();
    const another = newSession({ title: "Fan B", url: "https://www.grainger.com/product/123", quantity: "3", rejectedUrl: false });
    expect(dismissRequest({ ...retry, another, pending: new Promise<void>(() => {}) }, retry.requestKey)).toBeNull();
  });

  test("a receipt retry keeps the new link separate, even if Orders fails during the retry", () => {
    const link = newSession({ title: "Gasket", url: "https://www.grainger.com/product/123", quantity: "3", rejectedUrl: false });
    const retry = retryInterrupted({ ...link, interruptedKey: "po_interrupted" });
    expect(retry.requestKey).toBe("po_interrupted");
    expect(retry.draft).toEqual(EMPTY_DRAFT);
    expect(retry.another).toEqual(link);
    trackSend(ANN, retry.requestKey, TYPED, deferred().promise);
    erroredWith(retry);
    expect(keptForm(keeper, formOwner(ben)!)).toBeNull();
    const back = mountPanel(keeper, [ann]).session;
    expect(back?.pending).toBeDefined();
    expect(back?.retrying).toBe(true);
    expect(back?.draft).toEqual(TYPED);
    expect(afterConfirmation(back, retry.requestKey)).toEqual(link);
  });

  test("a blank Start another fallback is not a linked product", () => {
    const a = { ...newSession(), another: newSession() };
    erroredWith(a);
    forgetForm(keeper, ANN, a.requestKey);
    expect(mountPanel(keeper, [ann]).session).toBeNull();
  });

  test("an earlier send A landing during the error keeps the edits to B, shown directly", async () => {
    const sendA = deferred();
    trackSend(ANN, "po_earlier_a01", { ...TYPED, title: "Drill A" }, sendA.promise);
    const b = newSession();
    const edited = { ...TYPED, title: "Bits for B" };
    erroredWith(b, edited);

    // While A still waits, B comes back as B, not hidden behind A.
    expect(keptForm(keeper, ANN)?.requestKey).toBe(b.requestKey);
    expect(keptForm(keeper, ANN)?.pending).toBeUndefined();

    sendA.resolve("order_a");
    await sendA.promise;
    forgetForm(keeper, ANN, "po_earlier_a01");
    const back = mountPanel(keeper, [ann]).session;
    expect(back?.requestKey).toBe(b.requestKey);
    expect(back?.draft.title).toBe("Bits for B");
  });
});

test("the keeper lives in memory only", () => {
  const source = readFileSync(new URL("./kept-form.ts", import.meta.url), "utf8");
  expect(source).not.toMatch(/localStorage|sessionStorage|indexedDB|document\.cookie|new Map/);
});
