/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { expect, test } from "vitest";

import { api } from "../_generated/api";
import schema from "../schema";

/* A locked chat keeps only what its tab sealed. That goes for a reply that
   failed too: the reason is sealed, or it isn't kept. */

const modules = import.meta.glob("/convex/**/*.ts");
const BOB = { subject: "bob" };
const SEALED = "wlk1.aXY.c2VhbGVk";
const REASON = "The model is overloaded.";

/** Bob's tab reports a failed reply. Returns the row it leaves. */
async function fail(sent: { content: string; errorMessage?: string }) {
  const t = convexTest(schema, modules);
  const { threadId } = await t.withIdentity(BOB).mutation(api.lockedThreads.createLockedThread, {
    lock: {
      version: 1,
      salt: "c2FsdA",
      iterations: 1,
      passwordWrapped: "aXY.d3JhcA",
      recoveryWrapped: "aXY.d3JhcA",
    },
    lockedTitle: SEALED,
  });
  const { assistantId, attemptId } = await t.withIdentity(BOB).mutation(api.lockedThreads.sendLockedMessage, {
    threadId,
    content: SEALED,
    model: "Fast",
    thinking: false,
    attempts: true,
  });
  await t.withIdentity(BOB).mutation(api.lockedThreads.finishLockedTurn, {
    threadId,
    assistantId,
    attemptId,
    status: "error",
    ...sent,
  });
  return await t.run((ctx) => ctx.db.get(assistantId));
}

test("a failed reply keeps its reason sealed", async () => {
  expect(await fail({ content: SEALED })).toMatchObject({ status: "error", content: SEALED, sealed: true });
});

test("a reason that isn't sealed gives way to our own sentence", async () => {
  const reply = await fail({ content: "", errorMessage: REASON });
  expect(reply).toMatchObject({ status: "error", content: "This reply did not complete." });
  expect(reply?.sealed).toBeUndefined();
  expect(JSON.stringify(reply)).not.toContain(REASON);
});
