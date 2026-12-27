/// <reference types="vite/client" />
import streaming from "@convex-dev/persistent-text-streaming/test";
import { convexTest } from "convex-test";
import { afterEach, expect, test, vi } from "vitest";

import { api, internal } from "../_generated/api";
import schema from "../schema";

/* A file the model writes is stored under the name the chat shows and Download
   uses, while it's being written and after. */

const modules = import.meta.glob("/convex/**/*.ts");
const GUS = { subject: "gus", tokenIdentifier: "test|gus" };

afterEach(() => vi.unstubAllEnvs());

test("a file keeps one name while it's written and after", async () => {
  vi.stubEnv("FES_ACCESS_MODE", "public");
  const t = convexTest(schema, modules);
  streaming.register(t);
  const { threadId, assistantId } = await t.run(async (ctx) => {
    const threadId = await ctx.db.insert("threads", { userId: "gus", title: "Price list", createdAt: 1, updatedAt: 1 });
    const assistantId = await ctx.db.insert("messages", {
      threadId,
      userId: "gus",
      role: "assistant",
      content: "",
      status: "streaming",
      phases: [],
      createdAt: 2,
      updatedAt: 2,
    });
    return { threadId, assistantId };
  });
  const { documentId } = await t.mutation(internal.documents.openStreamingDocument, { threadId, userId: "gus", assistantId, format: "code" });
  const name = async () => (await t.withIdentity(GUS).query(api.documents.getDocument, { documentId }))?.fileName;
  const file = { documentId, title: "Price list", content: "belt,30", language: "csv" };

  await t.mutation(internal.documents.patchStreamingContent, { ...file, fileName: "price\u202Elist.csv" });
  expect(await name()).toBe("pricelist.csv");

  await t.mutation(internal.documents.finalizeDocument, { ...file, format: "code", fileName: "price\u202Elist.csv" });
  expect(await name()).toBe("pricelist.csv");
});
