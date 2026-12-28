// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { afterAll, afterEach, beforeAll, beforeEach, expect, mock, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

/* The Convex mutation is stood in for only while this file's tests run:
   a module mock outlives the file that made it. */
let active = false;
const purges: unknown[] = [];
const before = await import("convex/react");
mock.module("convex/react", () => ({
  ...before,
  useMutation: (ref: unknown) =>
    active
      ? async (args: unknown) => void purges.push(args)
      : before.useMutation(ref as never),
}));

const { holdFirstSend, latchIncognitoThread, openIncognitoChats, sweepsDone, useIncognitoActions } =
  await import("./incognito");

/** The browser's lock list, shared by every tab. */
function browserLocks(held = new Set<string>()) {
  return {
    request: async (name: string, whileHeld: () => Promise<void>) => {
      held.add(name);
      await whileHeld();
      held.delete(name);
    },
    query: async () => ({ held: [...held].map((name) => ({ name })) }),
  };
}
const giveLocks = (locks: ReturnType<typeof browserLocks>) =>
  Object.defineProperty(navigator, "locks", { value: locks, configurable: true });

function tab() {
  let actions!: ReturnType<typeof useIncognitoActions>;
  function Tab() {
    actions = useIncognitoActions();
    return null;
  }
  renderToStaticMarkup(<Tab />);
  return actions;
}
const settle = () => new Promise((resolve) => setTimeout(resolve));

beforeAll(() => {
  active = true;
});
beforeEach(() => {
  purges.length = 0;
});
afterEach(() => {
  tab().leave();
  Reflect.deleteProperty(navigator, "locks");
});
afterAll(() => {
  active = false;
});

test("a sweep keeps the chats open in other tabs", async () => {
  giveLocks(browserLocks(new Set(["fes-incognito:other_tab", "someone-elses-lock"])));

  tab().enter();
  await settle();

  expect(purges).toEqual([{ keep: ["other_tab"] }]);
});

test("a chat counts as open until this tab leaves it", async () => {
  giveLocks(browserLocks());
  const { enter, leave } = tab();
  enter();
  latchIncognitoThread("mine");
  await settle();
  expect(await openIncognitoChats()).toEqual(["mine"]);

  leave();
  await settle();

  expect(await openIncognitoChats()).toEqual([]);
  expect(purges.at(-1)).toEqual({ threadId: "mine" });
});

test("a browser without Web Locks sweeps everything, as before", async () => {
  tab().enter();
  await settle();

  expect(purges).toEqual([{ keep: [] }]);
});

test("a new chat can wait for a sweep that is still asking which chats are open", async () => {
  let answer = () => {};
  const asked = new Promise<void>((resolve) => (answer = resolve));
  const locks = browserLocks();
  giveLocks({ ...locks, query: () => asked.then(locks.query) });
  const order: string[] = [];

  tab().enter();
  const waited = sweepsDone().then(() => order.push(`after ${purges.length} sweep`));
  await settle();
  expect(order).toEqual([]);

  answer();
  await waited;
  expect(order).toEqual(["after 1 sweep"]);
});

test("a chat left while its first message is on its way is deleted once it exists", async () => {
  giveLocks(browserLocks());
  const { enter, leave, start } = tab();
  enter();
  let arrive = (_threadId: string) => {};
  const sent = start(() => new Promise<string>((resolve) => (arrive = resolve)));
  await settle();

  leave();
  enter();
  arrive("left_behind");
  await sent;
  await settle();

  expect(purges).toContainEqual({ threadId: "left_behind" });
  /* The next incognito chat isn't mixed up with it. */
  expect(await openIncognitoChats()).toEqual([]);
});

test("a first message that didn't go leaves nothing to ask about", async () => {
  giveLocks(browserLocks());
  const { enter, start } = tab();
  enter();

  await expect(start(() => Promise.reject(new Error("offline")))).rejects.toThrow("offline");

  latchIncognitoThread("next_try");
  await settle();
  expect(await openIncognitoChats()).toEqual(["next_try"]);
});

test("a message still waiting to be sent is thrown away with its chat", () => {
  const { enter, leave } = tab();
  enter();
  let thrownAway = 0;
  const release = holdFirstSend(() => (thrownAway += 1));

  leave();
  release?.();

  expect(thrownAway).toBe(1);
});

test("a message that never left takes its mark with it", () => {
  const { enter, leave } = tab();
  enter();
  let thrownAway = 0;
  holdFirstSend(() => (thrownAway += 1))?.();

  leave();

  expect(thrownAway).toBe(0);
});

test("only an empty incognito chat has a first message to hold", () => {
  expect(holdFirstSend(() => {})).toBeNull();
  tab().enter();
  latchIncognitoThread("mine");
  expect(holdFirstSend(() => {})).toBeNull();
});

test("a chat left while its first message waits for the sweep sends nothing", async () => {
  let answer = () => {};
  const asked = new Promise<void>((resolve) => (answer = resolve));
  const locks = browserLocks();
  giveLocks({ ...locks, query: () => asked.then(locks.query) });
  const { enter, leave, start } = tab();
  enter();
  let sends = 0;
  const sent = start(async () => `thread_${(sends += 1)}`);

  leave();
  answer();
  await sent;

  expect(sends).toBe(0);
});
