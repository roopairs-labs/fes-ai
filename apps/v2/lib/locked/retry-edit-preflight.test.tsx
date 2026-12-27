// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { getFunctionName } from "convex/server";
import { LOCKED_REQUEST_TOO_LARGE_MESSAGE } from "@whirl/backend/convex/uploads/limits";

import type { ChatMessage } from "../messages";

/* Retry and edit check the run they are about to start BEFORE the reset or
   the edit is written: a refusal writes nothing, so the reply (and the
   prompt) stay as they were. The hook runs for real; only the Convex and
   Clerk hooks are stood in for, and only while this file's tests run. */

let active = false;
const calls: string[] = [];
const before = { ...(await import("convex/react")) };
mock.module("convex/react", () => ({
  ...before,
  useMutation: (ref: unknown) => {
    if (!active) return before.useMutation(ref as never);
    const name = getFunctionName(ref as never);
    return async () => {
      calls.push(name);
      throw new Error(`reached ${name}`);
    };
  },
  useQueries: (requests: Record<string, { query: unknown }>) => {
    if (!active) return before.useQueries(requests as never);
    return Object.fromEntries(
      Object.entries(requests).map(([key, { query }]) => [
        key,
        getFunctionName(query as never) === "zeroRetention:lockedModels"
          ? { tiers: ["Fast"], slugs: [], known: true }
          : undefined,
      ]),
    );
  },
}));
const clerk = { ...(await import("@clerk/nextjs")) };
mock.module("@clerk/nextjs", () => ({
  ...clerk,
  useAuth: () => (active ? { getToken: async () => null } : clerk.useAuth()),
}));

const { useLockedMessageActions, LOCKED_NO_MODEL_MESSAGE, LOCKED_PROMPT_GONE_MESSAGE } = await import(
  "./use-locked-thread"
);
const { holdKey, forgetKey } = await import("./keyring");

type Actions = ReturnType<typeof useLockedMessageActions>;
let actions: Actions;
function Capture({ onActions }: { onActions: (value: Actions) => void }) {
  onActions(useLockedMessageActions());
  return null;
}

const threadId = "j57lockedpreflight0000000000000a";
const huge = '"'.repeat(6_400_000); // twice that once escaped: over 12 MiB
const prompt = (content: string): ChatMessage => ({ id: "p1", role: "user", content, createdAt: 100, updatedAt: 100 });
const reply: ChatMessage = {
  id: "r1",
  role: "assistant",
  content: "the good answer",
  status: "complete",
  model: "Fast",
  createdAt: 200,
  updatedAt: 200,
};
const snapshot = (messages: ChatMessage[]) => ({ messages, revision: 4 });

beforeAll(async () => {
  active = true;
  const key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
  holdKey(threadId, key, "lock-1");
  renderToStaticMarkup(
    <Capture
      onActions={(value) => {
        actions = value;
      }}
    />,
  );
});
afterAll(() => {
  active = false;
  forgetKey(threadId);
});

async function refusal(run: () => Promise<unknown>): Promise<string> {
  calls.length = 0;
  try {
    await run();
  } catch (error) {
    return (error as Error).message;
  }
  return "";
}

describe("locked retry and edit refuse before writing", () => {
  test("retry over the cap: plain message, nothing written", async () => {
    const message = await refusal(() => actions.retry(threadId, reply, snapshot([prompt(huge), reply])));
    expect(message).toBe(LOCKED_REQUEST_TOO_LARGE_MESSAGE);
    expect(calls).toEqual([]);
  });

  test("edit over the cap: plain message, neither prompt nor reply written", async () => {
    const message = await refusal(() => actions.edit(threadId, "p1", huge, snapshot([prompt("old"), reply])));
    expect(message).toBe(LOCKED_REQUEST_TOO_LARGE_MESSAGE);
    expect(calls).toEqual([]);
  });

  test("retry of a reply with no model recorded: refused before the reset", async () => {
    const unknown = { ...reply, model: undefined };
    const message = await refusal(() => actions.retry(threadId, unknown, snapshot([prompt("hi"), unknown])));
    expect(message).toBe(LOCKED_NO_MODEL_MESSAGE);
    expect(calls).toEqual([]);
  });

  test("retry of a photo-only prompt (photo never stored): refused, never rerun without it", async () => {
    const message = await refusal(() => actions.retry(threadId, reply, snapshot([prompt(""), reply])));
    expect(message).toBe(LOCKED_PROMPT_GONE_MESSAGE);
    expect(calls).toEqual([]);
  });

  test("controls: an ordinary retry and edit get as far as their mutation", async () => {
    expect(await refusal(() => actions.retry(threadId, reply, snapshot([prompt("hi"), reply])))).toBe(
      "reached lockedThreads:resetLockedTurn",
    );
    expect(calls).toEqual(["lockedThreads:resetLockedTurn"]);
    expect(await refusal(() => actions.edit(threadId, "p1", "new", snapshot([prompt("old"), reply])))).toBe(
      "reached lockedThreads:editLockedMessage",
    );
    expect(calls).toEqual(["lockedThreads:editLockedMessage"]);
  });
});
