/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { makeFunctionReference } from "convex/server";
import { describe, expect, test } from "vitest";

import schema from "../schema";
import type { MessagePhase } from "../validators";

/* The cards a reply shows for what its tools did. A card opens while the tool
   runs, and the result fills it in. Some models send a call all at once, so no
   card opened: the finished one goes where the text had got to. */

const modules = import.meta.glob("/convex/**/*.ts");
const RUN = "run-1";
type Kind = MessagePhase["kind"];

/** A running reply with these cards on it, and a way to save one more thing. */
async function reply(phases: MessagePhase[]) {
  const t = convexTest(schema, modules);
  const ids = await t.run(async (ctx) => {
    const at = { createdAt: 1, updatedAt: 1 };
    const threadId = await ctx.db.insert("threads", { userId: "ann", title: "Walk-in cooler", ...at });
    const row = { threadId, userId: "ann", role: "assistant" as const, content: "Here you go.", ...at };
    const assistantId = await ctx.db.insert("messages", { ...row, status: "streaming", streamId: RUN, phases });
    return { threadId, assistantId };
  });
  /** Makes one of the saves in inference.ts, and gives back the cards after it. */
  const save = async (name: string, result: Record<string, unknown>) => {
    const args = { assistantId: ids.assistantId, streamId: RUN, ...result };
    await t.mutation(makeFunctionReference<"mutation">(`inference:${name}`), args);
    return (await t.run((ctx) => ctx.db.get(ids.assistantId)))!.phases;
  };
  return { t, ...ids, save };
}

const open = (kind: Kind, contentOffset: number, fields = {}) =>
  ({ kind, pending: true, contentOffset, ...fields }) as MessagePhase;
const done = (kind: Kind, contentOffset: number, result: object) => ({ kind, ...result, contentOffset }) as MessagePhase;

/** What each tool saves when it finishes. Its card shows exactly that. */
const RESULTS: [Kind, string, Record<string, unknown>][] = [
  ["weather", "finalizeLastPendingWeather", { place: "Fremont, CA", temp: 64, tempUnit: "F" }],
  ["chart", "finalizeLastPendingChart", { chart: { type: "bar", title: "Box temperature", series: [{ name: "F", values: [38, 50] }] } }],
  ["calc", "finalizeLastPendingCalc", { expression: "12 * 8", result: "96", label: "Shelf feet" }],
  ["mcp", "finalizeLastPendingMcp", { server: "Work Orders", tool: "close_order", completed: "Closed the order", ok: true }],
  ["mcp", "finalizeLastPendingMcp", { server: "Work Orders", tool: "close_order", ok: false, error: "No such order", answeredError: true }],
  ["skill", "finalizeLastPendingSkill", { name: "Gasket guide", ok: true }],
  ["history", "finalizeLastPendingHistory", { query: "door gasket", matches: 2 }],
  ["integrationSuggestion", "finalizeLastPendingIntegrationSuggestion", { query: "work orders", items: [] }],
  ["question", "finalizeLastPendingQuestion", { questions: [{ id: "unit", prompt: "Which unit is it?", type: "text" }] }],
];

describe.each(RESULTS)("a %s result", (kind, name, result) => {
  test("fills in the newest open card of its kind, where that card was", async () => {
    const thinking = open("thought", 12, { durationMs: 0 });
    const { save } = await reply([open(kind, 4), open(kind, 9), thinking]);

    expect(await save(name, { ...result, contentOffset: 40 })).toEqual([
      open(kind, 4),
      done(kind, 9, result),
      thinking,
    ]);
  });

  test("gets a card of its own when none had opened", async () => {
    const earlier = done(kind, 4, result);
    const { save } = await reply([earlier]);

    expect(await save(name, { ...result, contentOffset: 40 })).toEqual([earlier, done(kind, 40, result)]);
  });
});

describe("a card with nothing to show goes away, and no other does", () => {
  test.each<[string, string, object, Kind, object]>([
    ["weather only the model needed", "dropLastPendingWeather", {}, "weather", {}],
    ["a chart that couldn't be drawn", "dropLastPendingChart", {}, "chart", {}],
    ["a store search with no match", "dropLastPendingIntegrationSuggestion", {}, "integrationSuggestion", {}],
    ["a form with no questions", "finalizeLastPendingQuestion", { questions: [] }, "question", {}],
    ["a document edit that changed nothing", "dropPendingDocumentPhase", { op: "edit" }, "document", { op: "edit" }],
    ["a page edit that changed nothing", "dropPendingHtmlPhase", { op: "edit" }, "html", { op: "edit" }],
  ])("%s", async (_name, name, args, kind, fields) => {
    const earlier = open(kind, 4, fields);
    const beingWritten = [open("document", 12, { op: "create" }), open("html", 15, { op: "create" })];
    const { save } = await reply([earlier, open(kind, 9, fields), ...beingWritten]);

    expect(await save(name, { ...args })).toEqual([earlier, ...beingWritten]);
  });
});

describe("two files changed in one reply", () => {
  test.each([
    ["document", "finalizeLastPendingDocument"],
    ["html", "finalizeLastPendingHtml"],
  ] as const)("a second save of one %s updates its card instead of adding one", async (kind, name) => {
    const { t, threadId, save } = await reply([]);
    const edited = await t.run(async (ctx) => {
      const row = { threadId, userId: "ann", title: "Plan", content: "Text", status: "complete" as const, updatedAt: 1 };
      const add = async () =>
        kind === "document"
          ? { op: "edit", ok: true, documentId: await ctx.db.insert("documents", row) }
          : { op: "edit", ok: true, mode: "full", htmlId: await ctx.db.insert("htmlArtifacts", { ...row, kind: "full" }) };
      return { plan: await add(), note: await add() };
    });

    await save(name, { ...edited.plan, editCount: 1, contentOffset: 4 });
    await save(name, { ...edited.note, editCount: 1, contentOffset: 9 });

    expect(await save(name, { ...edited.plan, editCount: 3, contentOffset: 40 })).toEqual([
      done(kind, 4, { ...edited.plan, editCount: 3 }),
      done(kind, 9, { ...edited.note, editCount: 1 }),
    ]);
  });
});
