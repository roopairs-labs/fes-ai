/// <reference types="vite/client" />
import streaming from "@convex-dev/persistent-text-streaming/test";
import { convexTest } from "convex-test";
import { ConvexError } from "convex/values";
import { expect, test } from "vitest";

import { api } from "../_generated/api";
import schema from "../schema";

/* The composer shows a ConvexError's own words and nothing else, so a refusal
   that retrying can't fix has to be one (apps/v2/lib/send-errors.ts). */

const modules = import.meta.glob("/convex/**/*.ts");
const ISSUER = "https://test.fes.ai";
const BOB = { subject: "bob", issuer: ISSUER, tokenIdentifier: `${ISSUER}|bob` };

test("the 21st message in a minute is refused with words the composer can show", async () => {
  const t = convexTest(schema, modules);
  streaming.register(t);
  await t.run(async (ctx) => {
    const now = Date.now();
    const threadId = await ctx.db.insert("threads", {
      userId: "bob",
      title: "Walk-in cooler",
      titleStatus: "ready",
      createdAt: now,
      updatedAt: now,
    });
    for (let sent = 0; sent < 20; sent++) {
      await ctx.db.insert("messages", {
        threadId,
        userId: "bob",
        role: "user",
        content: `Note ${sent + 1}`,
        createdAt: now,
        updatedAt: now,
      });
    }
  });

  const refusal = await t
    .withIdentity(BOB)
    .mutation(api.messages.sendUserMessage, { content: "One more" })
    .catch((error: unknown) => error);

  expect(refusal).toBeInstanceOf(ConvexError);
  expect((refusal as ConvexError<string>).data).toContain("You're sending messages too quickly.");
});
