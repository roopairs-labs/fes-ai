// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { afterAll, afterEach, beforeAll, beforeEach, expect, mock, test } from "bun:test";

import { mountInTest } from "@/components/team/mount-in-test";
import { openAuthPopup } from "@/lib/integrations-data";
import { useToasts } from "@/lib/toasts";

/* Where a sign-in ends up. The page runs for real; Convex, the router and the
   little of a browser that openAuthPopup touches are stood in for. */

const RETURN = "/connectors/verify?session_uri=session-1";
const PASTED_KEY = "/connectors/verify#flow=connector&server=row-1&attempt=try-1";

let active = false;
let answer: () => Promise<{ name: string }>;
let went: string[] = [];

const convex = { ...(await import("convex/react")) };
mock.module("convex/react", () => ({
  ...convex,
  useConvexAuth: () =>
    active ? { isLoading: false, isAuthenticated: true } : convex.useConvexAuth(),
  useAction: (ref: unknown) => (active ? () => answer() : convex.useAction(ref as never)),
}));
const navigation = { ...(await import("next/navigation")) };
mock.module("next/navigation", () => ({
  ...navigation,
  useRouter: () =>
    active ? { replace: (path: string) => went.push(path) } : navigation.useRouter(),
}));

const { VerifyConnector } = await import("./verify-connector");

const STOOD_IN = ["sessionStorage", "window", "opener", "close"] as const;
const browser = globalThis as Partial<Record<(typeof STOOD_IN)[number], unknown>>;
const real = STOOD_IN.map((name) => [name, browser[name]] as const);

function Page() {
  const said = useToasts().map(({ message }) => message);
  return (
    <>
      <VerifyConnector />
      <p>{said.join(" ")}</p>
    </>
  );
}

/** Presses Connect in a browser that blocks popups, so this tab leaves. */
async function leaveToSignIn(from = "/integrations") {
  browser.window = { open: () => null, location: new URL(from, "https://fes.test") };
  await openAuthPopup(async () => "https://vendor.test/authorize");
}

beforeAll(() => {
  active = true;
});
beforeEach(() => {
  went = [];
  answer = async () => ({ name: "Gmail" });
  const kept = new Map<string, string>();
  browser.sessionStorage = {
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => kept.set(key, value),
    removeItem: (key: string) => kept.delete(key),
  };
});
afterEach(() => {
  for (const [name, value] of real) {
    if (value === undefined) Reflect.deleteProperty(browser, name);
    else browser[name] = value;
  }
});
afterAll(() => {
  active = false;
});

for (const [from, why, address] of [
  ["/integrations", "to sign in", RETURN],
  ["/chat/thread-1", "to sign in", RETURN],
  ["/integrations", "to paste a key", PASTED_KEY],
]) {
  test(`a tab that left ${from} ${why} goes back there and says it worked`, async () => {
    await leaveToSignIn(from);
    const view = await mountInTest(<Page />, address);
    expect(went).toEqual([from]);
    expect(view.text()).toContain("Gmail connected.");
    await view.unmount();
  });
}

test("when that sign-in failed, it stays and says why", async () => {
  answer = async () => {
    throw new Error("Server Error");
  };
  let closed = false;
  browser.opener = { postMessage() {} };
  browser.close = () => {
    closed = true;
  };
  await leaveToSignIn();
  const view = await mountInTest(<Page />, RETURN);
  expect(closed).toBe(false);
  expect(went).toEqual([]);
  expect(view.text()).toContain("Couldn't finish connecting. Try again from Integrations.");
  expect(view.text()).toContain("Back to Integrations");
  await view.unmount();
});

test("a popup tells the window that opened it, and closes", async () => {
  const told: unknown[] = [];
  let closed = false;
  browser.opener = { postMessage: (message: unknown) => told.push(message) };
  browser.close = () => {
    closed = true;
  };
  const view = await mountInTest(<Page />, RETURN);
  expect(told).toEqual([{ type: "mcp-oauth", ok: true, name: "Gmail" }]);
  expect(closed).toBe(true);
  expect(went).toEqual([]);
  await view.unmount();
});

test("a popup cut off from its window says it can be closed", async () => {
  const view = await mountInTest(<Page />, RETURN);
  expect(view.text()).toContain("You can close this window and head back to FES AI.");
  expect(went).toEqual([]);
  await view.unmount();
});
