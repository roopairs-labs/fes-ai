/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";

import { internal } from "../_generated/api";
import schema from "../schema";

const modules = import.meta.glob("/convex/**/*.ts");

async function messageWithPending(t: ReturnType<typeof convexTest>) {
  return t.run(async (ctx) => {
    const threadId = await ctx.db.insert("threads", {
      userId: "alice",
      title: "Ice machines",
      createdAt: 0,
      updatedAt: 0,
    });
    return ctx.db.insert("messages", {
      threadId,
      userId: "alice",
      role: "assistant",
      content: "",
      createdAt: 0,
      updatedAt: 0,
      status: "streaming",
      phases: [
        { kind: "fes_listings", pending: true, contentOffset: 3, toolCallId: "early" },
        { kind: "fes_listings", pending: true, contentOffset: 25, toolCallId: "late" },
      ],
    });
  });
}

describe("FES phase finalize", () => {
  test("a result fills the pending phase its own tool call opened", async () => {
    const t = convexTest(schema, modules);
    const assistantId = await messageWithPending(t);

    await t.mutation(internal.fes.phases.finalize, {
      assistantId,
      toolCallId: "early",
      kind: "fes_listings",
      fes: { tool: "nearby" },
      contentOffset: 40,
    });

    const phases = (await t.run((ctx) => ctx.db.get(assistantId)))?.phases;
    expect(phases).toEqual([
      { kind: "fes_listings", fes: { tool: "nearby" }, contentOffset: 3 },
      { kind: "fes_listings", pending: true, contentOffset: 25, toolCallId: "late" },
    ]);
  });

  test("a call that never opened a phase appends instead of taking another's", async () => {
    const t = convexTest(schema, modules);
    const assistantId = await messageWithPending(t);

    await t.mutation(internal.fes.phases.finalize, {
      assistantId,
      toolCallId: "whole-call",
      kind: "fes_listings",
      error: "FES Directory had a problem answering. Try again shortly.",
      contentOffset: 40,
    });

    const phases = (await t.run((ctx) => ctx.db.get(assistantId)))?.phases;
    expect(phases?.filter((p) => p.pending)).toHaveLength(2);
    expect(phases?.at(-1)).toEqual({
      kind: "fes_listings",
      error: "FES Directory had a problem answering. Try again shortly.",
      contentOffset: 40,
    });
  });
});

describe("FES phase drop", () => {
  test("a duplicate call removes only its own pending card", async () => {
    const t = convexTest(schema, modules);
    const assistantId = await messageWithPending(t);

    await t.mutation(internal.fes.phases.drop, { assistantId, toolCallId: "late" });

    const phases = (await t.run((ctx) => ctx.db.get(assistantId)))?.phases;
    expect(phases).toEqual([
      { kind: "fes_listings", pending: true, contentOffset: 3, toolCallId: "early" },
    ]);
  });

  test("a call dropped before its card was added never shows one", async () => {
    const t = convexTest(schema, modules);
    const assistantId = await messageWithPending(t);
    const open = (toolCallId: string) =>
      t.mutation(internal.inference.addAssistantPhase, {
        assistantId,
        phase: { kind: "fes_listings", pending: true, contentOffset: 40, toolCallId },
        idempotencyKey: `tool:${toolCallId}`,
      });

    await t.mutation(internal.fes.phases.drop, { assistantId, toolCallId: "refused" });
    await open("refused");
    await open("next");

    const phases = (await t.run((ctx) => ctx.db.get(assistantId)))?.phases;
    expect(phases?.map((phase) => "toolCallId" in phase && phase.toolCallId)).toEqual(["early", "late", "next"]);
  });
});
