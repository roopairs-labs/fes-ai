/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { expect, test } from "vitest";

import { api } from "../_generated/api";
import schema from "../schema";

/* Taking back a message that waits behind a reply. Only the person who queued
   it can, and the answer tells nobody else whether it is still waiting. */

const modules = import.meta.glob("/convex/**/*.ts");
const ISSUER = "https://test.fes.ai";
const as = (subject: string) => ({ subject, issuer: ISSUER, tokenIdentifier: `${ISSUER}|${subject}` });

/** One message Bob has queued. */
async function queued() {
  const t = convexTest(schema, modules);
  const queuedId = await t.run(async (ctx) => {
    const threadId = await ctx.db.insert("threads", { userId: "bob", title: "Cooler", createdAt: 1, updatedAt: 1 });
    return await ctx.db.insert("queuedMessages", { threadId, userId: "bob", content: "Then the coil.", createdAt: 1 });
  });
  return {
    takeBack: (who: string) => t.withIdentity(as(who)).mutation(api.messageQueue.remove, { queuedId }),
    isWaiting: async () => (await t.run((ctx) => ctx.db.get(queuedId))) !== null,
  };
}

test("the person who queued a message can take it back", async () => {
  const { takeBack, isWaiting } = await queued();
  await takeBack("bob");
  expect(await isWaiting()).toBe(false);
});

test("for anyone else it stays, with the same answer as once it is gone", async () => {
  const { takeBack, isWaiting } = await queued();
  const whileWaiting = await takeBack("ann");
  expect(await isWaiting()).toBe(true);
  await takeBack("bob");
  expect(await takeBack("ann")).toEqual(whileWaiting);
});
