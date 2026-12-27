// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { afterAll, beforeAll, beforeEach, describe, expect, mock, test } from "bun:test";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { getFunctionName } from "convex/server";

import type { AccessMe } from "./team-access";

/* What the message box does when one of its small reads fails. The page stays
   up, so whatever a person taps next must not write over a saved value nobody
   has seen, and a locked chat must not open to a model nobody has cleared.
   The hooks run for real against a stand-in Convex client. */

const WAITING: AccessMe = {
  signedIn: true,
  mode: "invite_only",
  member: null,
  pendingRequest: { status: "pending", createdAt: 1 },
};
const MEMBER: AccessMe = {
  ...WAITING,
  member: { workspaceId: "w1", workspaceName: "Acme", role: "member", email: "casey@acme.test" },
  pendingRequest: null,
};
const ROWS: Record<string, unknown> = {
  "modelFavorites:get": ["Max", "openai/gpt-6"],
  "composerGates:get": { search: false, thinking: "high" },
  "zeroRetention:lockedModels": { tiers: ["Fast"], slugs: [], known: true },
  "messageQueue:listForThread": [{ id: "q1", content: "And the walk-in?", createdAt: 1, attachments: [] }],
};

let active = false;
let me = MEMBER;
let failing = false;
let saved: string[] = [];
let told: string[] = [];
const answer = (query: unknown, args: unknown) => {
  if (args === "skip") return undefined;
  const name = getFunctionName(query as never);
  if (name === "membership/access:me") return me;
  return failing ? new Error("Server Error") : ROWS[name];
};

const convexReact = { ...(await import("convex/react")) };
mock.module("convex/react", () => ({
  ...convexReact,
  useConvexAuth: () =>
    active ? { isLoading: false, isAuthenticated: true } : convexReact.useConvexAuth(),
  useMutation: (ref: never) =>
    active ? async () => void saved.push(getFunctionName(ref)) : convexReact.useMutation(ref),
  useQuery: (query: never, args: never) => {
    if (!active) return convexReact.useQuery(query, args);
    const result = answer(query, args);
    if (result instanceof Error) throw result;
    return result;
  },
  useQueries: (requests: Record<string, { query: never; args: never }>) =>
    active
      ? Object.fromEntries(Object.entries(requests).map(([key, { query, args }]) => [key, answer(query, args)]))
      : convexReact.useQueries(requests),
}));
const toasts = { ...(await import("./toasts")) };
mock.module("./toasts", () => ({
  ...toasts,
  showToast: (message: string, durationMs?: number) =>
    active ? void told.push(message) : toasts.showToast(message, durationMs),
}));

const { useSearchPref, useThinkingPref } = await import("./composer-gates");
const { useModelFavorites } = await import("./model-favorites");
const { useQueuedMessages } = await import("./message-queue");
const { lockedSendRejection, useLockedModelPolicy, useLockedModels } = await import("./locked/locked-models");

/** Runs a hook once and hands back what it returned. */
function run<T>(hook: () => T): T {
  let value: T;
  const Probe = (): ReactNode => {
    value = hook();
    return null;
  };
  renderToStaticMarkup(<Probe />);
  return value!;
}

const page = globalThis as { window?: unknown };
const realWindow = page.window;

beforeAll(() => {
  active = true;
  page.window = new EventTarget();
});
beforeEach(() => {
  me = MEMBER;
  failing = false;
  saved = [];
  told = [];
});
afterAll(() => {
  page.window = realWindow;
  active = false;
});

/** Each tap made and taken back, so the shared stores end where they began. */
const TAPS = {
  "a star": () => {
    run(useModelFavorites).toggleFavorite("Max");
    run(useModelFavorites).toggleFavorite("Max");
  },
  "the search toggle": () => {
    run(useSearchPref)[1](true);
    run(useSearchPref)[1](false);
  },
  "the thinking level": () => {
    run(useThinkingPref)[1]("high");
    run(useThinkingPref)[1]("low");
  },
};

describe.each(Object.entries(TAPS))("%s", (_name: string, tap: () => void) => {
  test("saves as usual once the saved value has loaded", () => {
    tap();
    expect(saved).toHaveLength(2);
    expect(told).toEqual([]);
  });

  test("never saves over a value that failed to load, and says so", () => {
    failing = true;
    tap();
    expect(saved).toEqual([]);
    expect(told).toHaveLength(2);
    expect(told[0]).toContain("It'll stay on this device for now.");
  });

  test("stays on this device for someone still waiting for access", () => {
    me = WAITING;
    tap();
    expect(saved).toEqual([]);
    expect(told).toEqual([]);
  });
});

test("the messages waiting to be sent never take the chat down with them", () => {
  const waiting = () => run(() => useQueuedMessages("j57c4w0x1n8sd2z9q0r1m3k5v7b9h2fe", true));
  expect(waiting()).toHaveLength(1);
  failing = true;
  expect(waiting()).toEqual([]);
});

describe("the models a locked chat may run", () => {
  test("the check behind every chat's locked actions stays closed when the read fails", () => {
    expect(lockedSendRejection("Fast", run(useLockedModelPolicy))).toBeNull();
    failing = true;
    expect(lockedSendRejection("Fast", run(useLockedModelPolicy))).toContain("still checking");
  });

  test("a locked chat's message box passes the failure on, so the chat can offer Try again", () => {
    failing = true;
    expect(() => run(() => useLockedModels(true, []))).toThrow("Server Error");
    expect(run(() => useLockedModels(false, [])).allowed).toEqual([]);
  });
});
