// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { afterAll, beforeAll, expect, mock, test } from "bun:test";
import { act, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { ConvexError } from "convex/values";
import type { Id } from "@whirl/backend/convex/_generated/dataModel";

/* Some limits are only known once the server says no. The pop-up then gives
   the server's reason. Any other failure is left to whoever asked. */

const CHAT = "j57c4w0x1n8sd2z9q0r1m3k5v7b9h2fe" as Id<"threads">;
let active = false;
let refusal: unknown;

const convexReact = { ...(await import("convex/react")) };
const refused = Object.assign(async () => Promise.reject(refusal), { withOptimisticUpdate: () => refused });
mock.module("convex/react", () => ({
  ...convexReact,
  useMutation: (mutation: never) => (active ? refused : convexReact.useMutation(mutation)),
  useAction: (action: never) => (active ? refused : convexReact.useAction(action)),
}));

const { useThreadActions } = await import("./threads");
const { useToasts } = await import("./toasts");

let seen: { actions: ReturnType<typeof useThreadActions>; popUps: string[] };
function Chat() {
  const actions = useThreadActions();
  const popUps = useToasts().map((toast) => toast.message);
  useEffect(() => {
    seen = { actions, popUps };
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
  root = createRoot(container);
  act(() => root.render(<Chat />));
});
afterAll(() => {
  act(() => root.unmount());
  Object.assign(page, realPage);
  active = false;
});

test.each([
  ["COMPACT_LIMIT", "You can compact more chats tomorrow.", () => seen.actions.compact(CHAT)],
  ["PIN_LIMIT", "You can pin up to 50 chats. Unpin one first.", () => seen.actions.setPinned(CHAT, true)],
])("%s is shown in the server's words", async (code: string, message: string, press: () => Promise<unknown>) => {
  refusal = new ConvexError({ code, message });
  await act(press);
  expect(seen.popUps.at(-1)).toBe(message);
});

test("any other failure isn't taken for a limit", async () => {
  const before = seen.popUps.length;
  refusal = new Error("Server Error");
  await expect(seen.actions.compact(CHAT)).rejects.toBe(refusal);
  expect(seen.popUps).toHaveLength(before);
});
