// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { afterAll, afterEach, beforeAll, expect, mock, test } from "bun:test";
import { getFunctionName } from "convex/server";
import type { ReactNode } from "react";

import { mountInTest } from "@/components/team/mount-in-test";
import type { ChatMessage } from "../messages";

/* A key opens one lock. Once the chat is locked again, in another tab or on
   another device, this tab forgets the key it had. Everything it seals says
   which lock it is for, so the server can check too. */

let active = false;
/** What the server says about the chat's lock: undefined while it loads. */
let current: unknown;
let sent: [string, unknown][] = [];

const convexReact = { ...(await import("convex/react")) };
mock.module("convex/react", () => ({
  ...convexReact,
  useConvex: () => (active ? {} : convexReact.useConvex()),
  useMutation: (ref: never) => {
    if (!active) return convexReact.useMutation(ref);
    return async ({ lockId }: { lockId?: string }) => {
      sent.push([getFunctionName(ref), lockId]);
      throw new Error("Sent");
    };
  },
  useQueries: (requests: Record<string, { query: never }>) => {
    if (!active) return convexReact.useQueries(requests as never);
    return Object.fromEntries(
      Object.entries(requests).map(([name, { query }]) => [
        name,
        getFunctionName(query) === "lockedThreads:lockFor" ? current : { tiers: ["Fast"], slugs: [], known: true },
      ]),
    );
  },
}));
const clerk = { ...(await import("@clerk/nextjs")) };
mock.module("@clerk/nextjs", () => ({
  ...clerk,
  useAuth: () => (active ? { getToken: async () => null } : clerk.useAuth()),
}));

const { forgetKey, holdKey, useIsThreadOpen } = await import("./keyring");
const { useForgetOldKeys } = await import("./old-keys");
const { useLockActions } = await import("./thread-lock");
const { useLockedMessageActions } = await import("./use-locked-thread");

const CHAT = "j57lockedagain000000000000000000";
const lockWith = (salt: string) => ({ version: 1 as const, salt, iterations: 1, passwordWrapped: "", recoveryWrapped: "" });
const FIRST = lockWith("Zmlyc3Q");

let key: CryptoKey;
let tab: Awaited<ReturnType<typeof mountInTest>>;
const open = async (element: ReactNode) => {
  holdKey(CHAT, key, FIRST.salt);
  tab = await mountInTest(element);
};

beforeAll(async () => {
  active = true;
  key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, true, ["encrypt", "decrypt"]);
});
afterEach(async () => {
  await tab.unmount();
  forgetKey(CHAT);
});
afterAll(() => {
  active = false;
});

function Chat() {
  useForgetOldKeys();
  return useIsThreadOpen(CHAT) ? "open" : "locked";
}

test.each([
  ["has the same lock", { lock: FIRST, lockedTitle: null }, "open"],
  ["has a new lock", { lock: lockWith("c2Vjb25k"), lockedTitle: null }, "locked"],
  ["has no lock", null, "locked"],
  ["can't be read right now", new Error("Server Error"), "open"],
  ["is still loading", undefined, "open"],
])("a chat that %s", async (_: string, answer: unknown, shown: string) => {
  current = { lock: FIRST, lockedTitle: null };
  await open(<Chat />);
  expect(tab.text()).toBe("open");

  current = answer;
  await tab.render(<Chat />);
  expect(tab.text()).toBe(shown);
});

test("everything a tab seals names the lock its key opens", async () => {
  let messages!: ReturnType<typeof useLockedMessageActions>;
  let locks!: ReturnType<typeof useLockActions>;
  const Capture = () => {
    messages = useLockedMessageActions();
    locks = useLockActions();
    return null;
  };
  await open(<Capture />);

  const prompt: ChatMessage = { id: "p1", role: "user", content: "Why is it warm?", createdAt: 1, updatedAt: 1 };
  const reply: ChatMessage = { id: "r1", role: "assistant", content: "The seal.", status: "complete", model: "Fast", createdAt: 2, updatedAt: 2 };
  const snapshot = { messages: [prompt, reply], revision: 1 };
  sent = [];
  for (const write of [
    () => messages.send({ threadId: CHAT, text: "And now?", model: "Fast", thinking: false, history: snapshot.messages }),
    () => messages.edit(CHAT, prompt.id, "Why is it cold?", snapshot),
    () => messages.retry(CHAT, reply, snapshot),
    () => locks.rename(CHAT, "Walk-in cooler"),
    () => locks.changePassword(CHAT, FIRST, "new password"),
  ]) {
    await expect(write()).rejects.toThrow("Sent");
  }

  expect(sent).toEqual([
    ["lockedThreads:sendLockedMessage", FIRST.salt],
    ["lockedThreads:editLockedMessage", FIRST.salt],
    ["lockedThreads:resetLockedTurn", FIRST.salt],
    ["lockedThreads:setLockedTitle", FIRST.salt],
    ["lockedThreads:setLockEnvelope", FIRST.salt],
  ]);
});
