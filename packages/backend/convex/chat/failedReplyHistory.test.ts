/// <reference types="vite/client" />
import streaming from "@convex-dev/persistent-text-streaming/test";
import { convexTest } from "convex-test";
import { expect, test } from "vitest";

import { internal } from "../_generated/api";
import type { Doc } from "../_generated/dataModel";
import schema from "../schema";

/* A failed reply is saved with the error as its text. Those are our words, so
   the next message must not send them to the model as something it said. What
   its tools did before it failed still counts. */

const modules = import.meta.glob("/convex/**/*.ts");

/** What the model is sent for a new message when `reply` came before it. */
async function sentAfter(reply: Pick<Doc<"messages">, "status" | "content" | "phases">) {
  const t = convexTest(schema, modules);
  streaming.register(t);
  await t.run(async (ctx) => {
    const threadId = await ctx.db.insert("threads", { userId: "ann", title: "Walk-in", createdAt: 1, updatedAt: 1 });
    const row = { threadId, userId: "ann" };
    await ctx.db.insert("messages", { ...row, role: "user", content: "why is the walk-in warm", createdAt: 1, updatedAt: 1 });
    await ctx.db.insert("messages", { ...row, role: "assistant", ...reply, createdAt: 2, updatedAt: 2 });
    await ctx.db.insert("messages", { ...row, role: "user", content: "and the ice machine", createdAt: 3, updatedAt: 3 });
    await ctx.db.insert("messages", { ...row, role: "assistant", content: "", status: "streaming", streamId: "next", createdAt: 4, updatedAt: 4 });
  });
  const { messages } = await t.query(internal.inference.getRequestForStream, { streamId: "next", userId: "ann" });
  return messages;
}

test.each(["__MODEL_KEY__:key_invalid", "AI provider error: This request requires more credits."])(
  "a reply that failed with %j is left out, and both questions go in one turn",
  async (content) => {
    const sent = await sentAfter({ status: "error", content });
    expect(sent.map((message) => message.role)).toEqual(["user"]);
    expect(JSON.stringify(sent)).toContain("why is the walk-in warm");
    expect(JSON.stringify(sent)).toContain("and the ice machine");
    expect(JSON.stringify(sent)).not.toContain(content);
  },
);

test("a picture painted before the reply failed is still mentioned", async () => {
  const sent = await sentAfter({
    status: "error",
    content: "__MODEL_KEY__:key_invalid",
    phases: [{ kind: "image", prompt: "a walk-in floor plan", images: ["https://files.test/plan.png"] }],
  });
  expect(JSON.stringify(sent)).toContain("a walk-in floor plan");
  expect(JSON.stringify(sent)).not.toContain("__MODEL_KEY__");
});

test("a reply the person stopped keeps its text", async () => {
  const sent = await sentAfter({ status: "stopped", content: "Check the condenser" });
  expect(sent.map((message) => message.role)).toEqual(["user", "assistant", "user"]);
  expect(sent[1]?.content).toBe("Check the condenser");
});
