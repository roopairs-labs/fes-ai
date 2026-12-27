// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, mock, test } from "bun:test";
import { act, useEffect, useSyncExternalStore } from "react";
import { createRoot, type Root } from "react-dom/client";
import { getFunctionName } from "convex/server";

/* The chat history is two requests among many. When one of them fails, the
   app around it stays up, chats that already loaded stay where they are, and
   Try again asks again. The provider and its error boundary run for real
   against a stand-in Convex client. */

const world = { signedIn: true, failing: "", loading: false };
const START = { ...world };
let active = false;
let version = 0;
const listeners = new Set<() => void>();
const useVersion = () =>
  useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => version,
  );

const CHATS = [{ id: "chat", pinnedAt: null, updatedAt: 1 }];
const NO_PINS: never[] = [];
const loadMore = () => {};
function read<T>(query: never, args: unknown, value: T): T | undefined {
  if (args === "skip") return undefined;
  if (getFunctionName(query) === world.failing) throw new Error("Server Error");
  return world.loading ? undefined : value;
}

const convexReact = { ...(await import("convex/react")) };
mock.module("convex/react", () => ({
  ...convexReact,
  useConvexAuth: () => {
    useVersion();
    return active ? { isLoading: false, isAuthenticated: world.signedIn } : convexReact.useConvexAuth();
  },
  useQuery: (query: never, args: never) => {
    useVersion();
    return active ? read(query, args, NO_PINS) : convexReact.useQuery(query, args);
  },
  usePaginatedQuery: (query: never, args: never, options: never) => {
    useVersion();
    if (!active) return convexReact.usePaginatedQuery(query, args, options);
    const results = read(query, args, CHATS);
    return { results: results ?? NO_PINS, status: results ? "Exhausted" : "LoadingFirstPage", loadMore };
  },
}));

const { useConvexAuth } = await import("convex/react");
const { ThreadsProvider, useThreadPaging, useThreads } = await import("./threads");

/** What the rest of the app reads about the chat history. */
let seen: { chats: string[] | undefined; failed: boolean; retry: () => void };
function App() {
  const { isAuthenticated } = useConvexAuth();
  const chats = useThreads(isAuthenticated)?.map((chat) => chat.id);
  const { failed, retry } = useThreadPaging(isAuthenticated);
  useEffect(() => {
    seen = { chats, failed, retry };
  });
  return null;
}

/* Nothing here draws, so React only needs somewhere to hang its root. */
const container = { nodeType: 1, tagName: "DIV", ownerDocument: null, addEventListener: () => {} } as unknown as HTMLElement;
const page = globalThis as { window?: unknown; IS_REACT_ACT_ENVIRONMENT?: boolean };
const realPage = { window: page.window, IS_REACT_ACT_ENVIRONMENT: page.IS_REACT_ACT_ENVIRONMENT };
let root: Root;

beforeAll(() => {
  active = true;
  Object.assign(page, { window: { HTMLIFrameElement: class {} }, IS_REACT_ACT_ENVIRONMENT: true });
});
beforeEach(() => {
  Object.assign(world, START);
  root = createRoot(container, { onCaughtError: () => {} });
});
afterEach(() => act(() => root.unmount()));
afterAll(() => {
  Object.assign(page, realPage);
  active = false;
});

const open = () =>
  act(() =>
    root.render(
      <ThreadsProvider>
        <App />
      </ThreadsProvider>,
    ),
  );
const change = (next: Partial<typeof world>) =>
  act(() => {
    Object.assign(world, next);
    version += 1;
    for (const listener of listeners) listener();
  });

describe.each(["threads:listPage", "threads:listPinnedForCurrentUser"])("when %s fails", (failing: string) => {
  test("the app stays up, and nothing waits for the chats", () => {
    world.failing = failing;
    open();
    expect(seen).toMatchObject({ chats: [], failed: true });
  });

  test("Try again loads them", () => {
    world.failing = failing;
    open();
    world.failing = "";
    act(() => seen.retry());
    expect(seen).toMatchObject({ chats: ["chat"], failed: false });
  });

  test("chats that already loaded stay, also while it tries again", () => {
    open();
    change({ failing });
    expect(seen).toMatchObject({ chats: ["chat"], failed: true });
    Object.assign(world, { failing: "", loading: true });
    act(() => seen.retry());
    expect(seen).toMatchObject({ chats: ["chat"], failed: false });
  });

  test("the next person to sign in never sees the chats it kept", () => {
    open();
    change({ failing });
    change({ signedIn: false });
    change({ signedIn: true, failing: "", loading: true });
    expect(seen).toMatchObject({ chats: undefined, failed: false });
  });
});
