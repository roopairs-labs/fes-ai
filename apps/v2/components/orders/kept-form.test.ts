// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

import { formOwner, rebindForm } from "./form-owner";
import { clearKeptForms, forgetForm, keepOnUnmount, keptForm } from "./kept-form";
import { EMPTY_DRAFT, type RequestDraft } from "./order-model";
import { forgetSends, newSession, trackSend, type RequestSession } from "./request-session";

/* A failed overview read throws into the Orders error screen and unmounts
   the panel. The half-typed request must come back after Try again, but
   only to the same person in the same workspace, and never as a second
   copy of a send that was already on its way. */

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
  const promise = new Promise<unknown>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

/* The panel's own steps: mount, bind on the first overview answer (restore
   when nothing is open), then the effect that clears the memory. */
type Overview = { workspaceId: string; userId: string } | undefined;

function mountPanel(answers: Overview[], open: RequestSession | null = null) {
  let bound: string | null = null;
  let session = open;
  for (const overview of answers) {
    const next = rebindForm(bound, formOwner(overview), false);
    if (next.bound !== bound) {
      if (next.close) session = null;
      else if (session === null && next.bound !== null) session = keptForm(next.bound);
      bound = next.bound;
      if (bound !== null) clearKeptForms();
    }
  }
  return { bound, session };
}

afterEach(() => {
  clearKeptForms();
  forgetSends(ANN);
});

describe("an overview read that fails with a request open", () => {
  test("Try again brings back what was typed, under the same key", () => {
    const open = newSession();
    expect(keepOnUnmount(ANN, open, TYPED, true)).toBe(true);
    const { session } = mountPanel([undefined, ann]);
    expect(session?.requestKey).toBe(open.requestKey);
    expect(session?.draft).toEqual(TYPED);
  });

  test("it comes back once, then the memory is empty", () => {
    keepOnUnmount(ANN, newSession(), TYPED, true);
    mountPanel([ann]);
    expect(keptForm(ANN)).toBeNull();
    expect(mountPanel([ann]).session).toBeNull();
  });

  test("a failure that persists keeps it until someone is verified", () => {
    const open = newSession();
    keepOnUnmount(ANN, open, TYPED, true);
    // The remounted panel throws again before any answer: nothing binds.
    expect(mountPanel([undefined]).session).toBeNull();
    keepOnUnmount(null, null, null, true);
    expect(mountPanel([ann]).session?.requestKey).toBe(open.requestKey);
  });

  test("a teammate on the same tablet gets nothing, and Ann's draft is gone from memory", () => {
    keepOnUnmount(ANN, newSession(), TYPED, true);
    expect(mountPanel([ben]).session).toBeNull();
    expect(keptForm(ANN)).toBeNull();
  });

  test("the same person on another workspace gets nothing", () => {
    keepOnUnmount(ANN, newSession(), TYPED, true);
    expect(mountPanel([{ ...ann, workspaceId: "ws_2" }]).session).toBeNull();
  });

  test("leaving Orders on purpose still closes the form", () => {
    keepOnUnmount(ANN, newSession(), TYPED, true);
    expect(keepOnUnmount(ANN, newSession(), TYPED, false)).toBe(false);
    expect(mountPanel([ann]).session).toBeNull();
  });

  test("an unedited handoff keeps its refused-link note, an edited one drops it", () => {
    const refused = { ...newSession(), droppedUrl: true };
    keepOnUnmount(ANN, refused, null, true);
    expect(keptForm(ANN)?.droppedUrl).toBe(true);
    keepOnUnmount(ANN, refused, TYPED, true);
    expect(keptForm(ANN)?.droppedUrl).toBe(false);
  });

  test("the recovery check comes back as the recovery check", () => {
    const checking = { ...newSession(), interruptedKey: "po_interrupt01" };
    keepOnUnmount(ANN, checking, null, true);
    expect(mountPanel([ann]).session?.interruptedKey).toBe("po_interrupt01");
  });
});

describe("no second copy of a send", () => {
  test("a send of the same key still waiting comes back locked, as that send", () => {
    const open = newSession();
    trackSend(ANN, open.requestKey, TYPED, deferred().promise);
    keepOnUnmount(ANN, open, TYPED, true);
    const back = mountPanel([ann]).session;
    expect(back?.requestKey).toBe(open.requestKey);
    expect(back?.pending).toBeDefined();
    expect(back?.another).toBeUndefined();
  });

  test("a send that landed leaves nothing to restore", async () => {
    const open = newSession();
    const send = deferred();
    trackSend(ANN, open.requestKey, TYPED, send.promise);
    keepOnUnmount(ANN, open, TYPED, true);
    send.resolve("order_1");
    await send.promise;
    forgetForm(ANN, open.requestKey);
    expect(mountPanel([ann]).session).toBeNull();
  });

  test("a landed send only forgets its own form", () => {
    const open = newSession();
    keepOnUnmount(ANN, open, TYPED, true);
    forgetForm(ANN, "po_someoneelse1");
    expect(keptForm(ANN)?.requestKey).toBe(open.requestKey);
  });
});

test("the kept form lives in memory only", () => {
  const source = readFileSync(new URL("./kept-form.ts", import.meta.url), "utf8");
  expect(source).not.toMatch(/localStorage|sessionStorage|indexedDB|document\.cookie/);
});
