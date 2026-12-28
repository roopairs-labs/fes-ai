// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, jest, mock, test } from "bun:test";
import { act, memo, useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { getFunctionName } from "convex/server";
import type { Id } from "@whirl/backend/convex/_generated/dataModel";

/* The chat history is two requests among many. When one of them fails, the
   app around it stays up, chats that already loaded stay where they are, and
   Try again asks again. The provider and its error boundary run for real
   against a stand-in Convex client. */

const LIST = "threads:listPage";
const PINNED = "threads:listPinnedForCurrentUser";
const OPEN_CHAT = "threads:getForCurrentUser";
const CHECK = "threads:existsForCurrentUser";
const CHAT = "j57c4w0x1n8sd2z9q0r1m3k5v7b9h2fe" as Id<"threads">;
const CHATS = [{ id: CHAT, title: "Fryer", pinnedAt: null, folderId: null, updatedAt: 1, locked: false }];
const NO_CHATS: typeof CHATS = [];

const world = { signedIn: true, failing: [] as string[], loading: [] as string[], chats: CHATS, locked: false };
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

const loadMore = () => {};
function read<T>(query: never, args: unknown, value: T): T | undefined {
  if (args === "skip") return undefined;
  const name = getFunctionName(query);
  if (world.failing.includes(name)) throw new Error("Server Error");
  return world.loading.includes(name) ? undefined : value;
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
    return active ? read(query, args, NO_CHATS) : convexReact.useQuery(query, args);
  },
  usePaginatedQuery: (query: never, args: never, options: never) => {
    useVersion();
    if (!active) return convexReact.usePaginatedQuery(query, args, options);
    const results = read(query, args, world.chats);
    return { results: results ?? NO_CHATS, status: results ? "Exhausted" : "LoadingFirstPage", loadMore };
  },
  /* The open chat, read on its own. A question just asked has no answer yet. */
  useQueries: (queries: Record<string, { query: never; args: unknown }>) => {
    useVersion();
    const name = queries.value && getFunctionName(queries.value.query);
    const [answered, setAnswered] = useState<string>();
    useEffect(() => setAnswered(name), [name]);
    if (!active) return convexReact.useQueries(queries as never);
    if (!name || name !== answered) return {};
    if (world.failing.includes(name)) return { value: new Error("Server Error") };
    return { value: name === CHECK ? true : { ...CHATS[0], locked: world.locked } };
  },
  useMutation: (mutation: never) => (active ? accepted : convexReact.useMutation(mutation)),
  useAction: (action: never) => (active ? accepted : convexReact.useAction(action)),
}));
const accepted = Object.assign(async () => {}, { withOptimisticUpdate: () => accepted });

const { useConvexAuth } = await import("convex/react");
const { ThreadsProvider, useThreadActions, useThreadExists, useThreadPaging, useThreads, useThreadSummary } =
  await import("./threads");

/** What the rest of the app reads about the chat history. */
let seen: {
  chats: string[] | undefined;
  row: ReturnType<typeof useThreadSummary>;
  openChat: ReturnType<typeof useThreadSummary>;
  exists: boolean | undefined;
  failed: boolean;
  wholeHistory: boolean;
  retry: () => void;
  actions: ReturnType<typeof useThreadActions>;
};
/** Whether the open chat was known to exist, each time the app drew. */
let existed: Array<boolean | undefined> = [];
function App() {
  const { isAuthenticated } = useConvexAuth();
  const rows = useThreads(isAuthenticated);
  const openChat = useThreadSummary(CHAT, isAuthenticated);
  const exists = useThreadExists(CHAT, isAuthenticated);
  const { failed, exhausted: wholeHistory, retry } = useThreadPaging(isAuthenticated);
  const actions = useThreadActions();
  useEffect(() => {
    seen = { chats: rows?.map((chat) => chat.id), row: rows?.[0], openChat, exists, failed, wholeHistory, retry, actions };
    existed.push(exists);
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

const open = (more?: ReactNode) =>
  act(() =>
    root.render(
      <ThreadsProvider>
        <App />
        {more}
      </ThreadsProvider>,
    ),
  );
const change = (next: Partial<typeof world>) =>
  act(() => {
    Object.assign(world, next);
    version += 1;
    for (const listener of listeners) listener();
  });

describe.each([LIST, PINNED])("when %s fails", (failing: string) => {
  test("the app stays up, and nothing waits for the chats", () => {
    world.failing = [failing];
    open();
    expect(seen).toMatchObject({ chats: [], failed: true });
  });

  test("Try again loads them", () => {
    world.failing = [failing];
    open();
    world.failing = [];
    act(() => seen.retry());
    expect(seen).toMatchObject({ chats: [CHAT], failed: false });
  });

  test("chats that already loaded stay, also while it tries again", () => {
    open();
    change({ failing: [failing] });
    expect(seen).toMatchObject({ chats: [CHAT], failed: true });
    Object.assign(world, { failing: [], loading: [failing] });
    act(() => seen.retry());
    expect(seen).toMatchObject({ chats: [CHAT], failed: false, wholeHistory: false });
  });

  test("the next person to sign in never sees the chats it kept", () => {
    open();
    change({ failing: [failing] });
    change({ signedIn: false });
    change({ signedIn: true, failing: [], loading: [LIST, PINNED] });
    expect(seen).toMatchObject({ chats: undefined, failed: false });
  });
});

describe("after the list fails with chats on screen", () => {
  beforeEach(() => {
    open();
    change({ failing: [LIST] });
  });

  test("the open chat still learns that it was locked, also while the list loads again", () => {
    change({ locked: true });
    expect(seen.openChat).toMatchObject({ locked: true });
    Object.assign(world, { failing: [], loading: [LIST, PINNED] });
    act(() => seen.retry());
    expect(seen.openChat).toMatchObject({ locked: true });
  });

  test("the open chat stays as it was when it can't be read either", () => {
    change({ failing: [LIST, OPEN_CHAT, CHECK] });
    expect(seen).toMatchObject({ openChat: { title: "Fryer" }, exists: true });
  });

  test("an older chat stays open when the list starts again without it", () => {
    existed = [];
    Object.assign(world, { failing: [], chats: NO_CHATS });
    act(() => seen.retry());
    expect(seen).toMatchObject({ chats: [], failed: false });
    expect(new Set(existed)).toEqual(new Set([true]));
  });

  test("changes made to a chat show", async () => {
    await act(() => seen.actions.rename(CHAT, "Oven"));
    await act(() => seen.actions.setPinned(CHAT, true));
    expect(seen.row).toMatchObject({ title: "Oven", pinnedAt: expect.any(Number) });
  });

  test("a deleted chat doesn't come back", async () => {
    jest.useFakeTimers();
    /* Undo's time starts once the server has answered. */
    await act(async () => seen.actions.requestDelete({ id: CHAT, title: "Fryer" }));
    await act(async () => jest.advanceTimersByTime(20_000));
    jest.useRealTimers();
    expect(seen.chats).toEqual([]);
  });
});

test("the app stays up when neither the list nor the open chat can be read", () => {
  world.failing = [LIST, OPEN_CHAT, CHECK];
  open();
  expect(seen).toMatchObject({ failed: true, openChat: undefined, exists: true });
});

test("a change to the list leaves the menus that only act on a chat alone", () => {
  let drawn = 0;
  const Menu = memo(function Menu() {
    useThreadActions();
    useEffect(() => void (drawn += 1));
    return null;
  });
  open(<Menu />);
  drawn = 0;
  change({ chats: [{ ...CHATS[0], title: "Oven" }] });
  expect(seen.row).toMatchObject({ title: "Oven" });
  expect(drawn).toBe(0);
});
