/// <reference types="vite/client" />
import streaming from "@convex-dev/persistent-text-streaming/test";
import { convexTest } from "convex-test";
import { makeFunctionReference } from "convex/server";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { mcpServerRevision } from "../agentKit/binding";
import { PLAIN_CHAT_APPROVAL_KEY } from "../agentKit/policy";
import { readDocumentBody, readHtmlBody } from "../artifactContent";
import schema from "../schema";
import type { MessagePhase } from "../validators";

/* Every save a turn can make to its reply, tried once the reply has ended. A
   turn runs on for a moment after Stop, so each save has to name its run and
   check it (inference/replyAttempt.ts). A new one fails here until it is on
   the list below, and then until it has that check. */

const modules = import.meta.glob("/convex/**/*.ts");
const OWN_RUN = "run-1";

/** One unfinished card of each kind, for a save to settle. */
const UNFINISHED: MessagePhase[] = [
  { kind: "thought", durationMs: 0, pending: true },
  { kind: "search", sources: 0, pending: true },
  { kind: "fetch", sources: 0, pending: true },
  { kind: "calc", pending: true },
  { kind: "weather", pending: true },
  { kind: "mcp", pending: true },
  { kind: "skill", pending: true },
  { kind: "history", pending: true },
  { kind: "integrationSuggestion", pending: true },
  { kind: "question", pending: true },
  { kind: "chart", pending: true },
  { kind: "image", pending: true },
  { kind: "document", op: "create", pending: true },
  { kind: "html", op: "create", mode: "inline", pending: true },
  { kind: "fes_listings", toolCallId: "call_1", pending: true },
  {
    kind: "fes_products",
    toolCallId: "call_2",
    fes: {
      tool: "search_stores",
      input: { term: "fan motor", quantity: 1 },
      output: { status: "searched", stores: [], searchedAt: "2026-12-27T08:00:00.000Z" },
    },
  },
];

type Reply = { status: "streaming" | "stopped" | "complete" | "error"; streamId?: string };

const EDITS = [{ find: "first", replace: "last" }];

/** A chat of Bob's whose newest reply is `reply`, and what its turn made. */
async function chatWith(reply: Reply) {
  const t = convexTest(schema, modules);
  streaming.register(t);
  const ids = await t.run(async (ctx) => {
    const at = { createdAt: 1, updatedAt: 1 };
    const threadId = await ctx.db.insert("threads", { userId: "bob", title: "Cooler", ...at });
    const workspaceId = await ctx.db.insert("workspaces", { name: "Bob's", ownerUserId: "bob", createdAt: 1 });
    await ctx.db.insert("memberships", {
      workspaceId,
      userId: "bob",
      email: "bob@example.com",
      role: "owner",
      status: "active",
      ...at,
    });
    const madeByBob = { threadId, userId: "bob", title: "", content: "Check the fan first.", updatedAt: 1 };
    const documentId = await ctx.db.insert("documents", madeByBob);
    const htmlId = await ctx.db.insert("htmlArtifacts", { ...madeByBob, kind: "inline", status: "streaming" });
    const assistantId = await ctx.db.insert("messages", {
      threadId,
      userId: "bob",
      role: "assistant",
      content: "Check the fan.",
      // A page that has begun has its id on its card; the newest one doesn't yet.
      phases: [{ kind: "html", op: "create", mode: "inline", htmlId, pending: true }, ...UNFINISHED],
      ...reply,
      ...at,
    });
    const serverId = await ctx.db.insert("mcpServers", {
      userId: "bob",
      name: "Gmail",
      url: "https://mail.example.com/mcp",
      enabled: true,
      authExpiredAt: 1,
      ...at,
    });
    const serverRevision = await mcpServerRevision((await ctx.db.get(serverId))!);
    const storageId = await ctx.storage.store(new Blob(["png"], { type: "image/png" }));
    return { threadId, assistantId, documentId, htmlId, serverId, serverRevision, storageId };
  });
  /** The reply, the document and page it made, and how much there is of
   *  everything else a save can create. */
  const saved = () =>
    t.run(async (ctx) => ({
      reply: (await ctx.db.get(ids.assistantId))!,
      documents: await Promise.all((await ctx.db.query("documents").collect()).map((row) => readDocumentBody(ctx, row))),
      pages: await Promise.all((await ctx.db.query("htmlArtifacts").collect()).map((row) => readHtmlBody(ctx, row))),
      approvals: (await ctx.db.query("agentApprovals").collect()).length,
      files: (await ctx.db.query("uploads").collect()).length,
      jobs: (await ctx.db.system.query("_scheduled_functions").collect()).length,
    }));
  return { t, ids, saved };
}
type Ids = Awaited<ReturnType<typeof chatWith>>["ids"];

/** The saves, by function, with the rest of what each is called with. */
const SAVES: Record<string, (ids: Ids) => Record<string, unknown>> = {
  "agentApprovals:requestApproval": ({ threadId, serverId, serverRevision }) => ({
    threadId,
    userId: "bob",
    agentKey: PLAIN_CHAT_APPROVAL_KEY,
    serverId,
    serverRevision,
    integration: "Gmail",
    tool: "GMAIL_SEND_EMAIL",
    arguments: "{}",
  }),
  "connectedApps/holdReply:holdForSignIn": ({ serverId }) => ({
    apps: [{ serverId, name: "Gmail", askedNow: true }],
  }),
  "documents:applyDocumentEdits": ({ threadId, documentId }) => ({ threadId, userId: "bob", documentId, edits: EDITS }),
  "documents:openStreamingDocument": ({ threadId }) => ({ threadId, userId: "bob", format: "markdown" }),
  "fes/phases:drop": () => ({ toolCallId: "call_1" }),
  "fes/phases:finalize": () => ({ toolCallId: "call_1", kind: "fes_listings", error: "No answer." }),
  "fesData/phases:finalize": () => ({ toolCallId: "call_4", error: "No answer.", contentOffset: 0 }),
  "html:applyHtmlEdits": ({ threadId, htmlId }) => ({ threadId, userId: "bob", htmlId, edits: EDITS }),
  "html:createStreamingHtml": ({ threadId }) => ({ threadId, userId: "bob", kind: "inline" }),
  "inference:addAssistantPhase": () => ({ phase: { kind: "calc", pending: true } }),
  "inference:adoptGeneratedImage": ({ storageId }) => ({ storageId }),
  "inference:attachGeneratedImage": () => ({ attachment: { id: "1", name: "a.png", size: 3, type: "image/png" } }),
  "inference:attachStreamingHtmlId": ({ htmlId }) => ({ htmlId, mode: "inline" }),
  "inference:beginImageGeneration": ({ threadId }) => ({
    threadId,
    userId: "bob",
    prompt: "a cooler",
    callIdx: 0,
    contentOffset: 0,
    billingKey: "paint-1",
  }),
  "inference:clearPendingPhases": () => ({}),
  "inference:describeLastPendingMcp": () => ({ server: "Gmail" }),
  "inference:dropLastPendingChart": () => ({}),
  "inference:dropLastPendingIntegrationSuggestion": () => ({}),
  "inference:dropLastPendingWeather": () => ({}),
  "inference:dropPendingDocumentPhase": () => ({ op: "create" }),
  "inference:dropPendingHtmlPhase": () => ({ op: "create" }),
  "inference:dropPendingToolPhase": () => ({ opened: { kind: "calc", pending: true } }),
  "inference:finalizeLastPendingCalc": () => ({ expression: "1 + 1", result: "2" }),
  "inference:finalizeLastPendingChart": () => ({ chart: { type: "bar", title: "Temperatures", series: [] } }),
  "inference:finalizeLastPendingDocument": ({ documentId }) => ({ op: "create", documentId, ok: true }),
  "inference:finalizeLastPendingFetch": () => ({ sources: 1 }),
  "inference:finalizeLastPendingHistory": () => ({ query: "fan", matches: 1 }),
  "inference:finalizeLastPendingHtml": ({ htmlId }) => ({ op: "create", mode: "inline", htmlId, ok: true }),
  "inference:finalizeLastPendingImage": () => ({ ok: false, error: "No picture." }),
  "inference:finalizeLastPendingIntegrationSuggestion": () => ({ items: [] }),
  "inference:finalizeLastPendingMcp": () => ({ server: "Gmail", tool: "GMAIL_SEND_EMAIL", ok: true }),
  "inference:finalizeLastPendingQuestion": () => ({ questions: [] }),
  "inference:finalizeLastPendingSearch": () => ({ sources: 1 }),
  "inference:finalizeLastPendingSkill": () => ({ name: "Coolers", ok: true }),
  "inference:finalizeLastPendingThought": () => ({ durationMs: 5, text: "Likely airflow." }),
  "inference:finalizeLastPendingWeather": () => ({ place: "Fremont" }),
  "inference:promoteStreamingArtifactToFull": ({ htmlId }) => ({ htmlId }),
  "inference:recordAssistantHeartbeat": () => ({}),
  "inference:setAssistantStats": () => ({ outputTokens: 5 }),
  "inference:setAssistantStatus": () => ({ status: "streaming", content: "It started again." }),
  "inference:storeGeneratedImage": () => ({ bytes: new TextEncoder().encode("png").buffer, contentType: "image/png" }),
  "storeSearch/claim:answered": () => ({ userId: "bob", toolCallId: "call_2", stores: [{ store: "lowes", status: "failed" }] }),
  "storeSearch/claim:forReply": () => ({
    userId: "bob",
    toolCallId: "call_3",
    contentOffset: 0,
    product: "door gasket",
    quantity: 1,
  }),
  "storeSearch/claim:offer": () => ({ userId: "bob", contentOffset: 0, product: "door gasket" }),
};

/** These still go through for a reply's own run after it has ended. They
 *  settle or remove a card it already has, or note what it cost. */
const TIDY_UP = new Set([
  "fes/phases:drop",
  "inference:attachStreamingHtmlId",
  "inference:clearPendingPhases",
  "inference:dropLastPendingChart",
  "inference:dropLastPendingIntegrationSuggestion",
  "inference:dropLastPendingWeather",
  "inference:dropPendingDocumentPhase",
  "inference:dropPendingHtmlPhase",
  "inference:dropPendingToolPhase",
  "inference:finalizeLastPendingDocument",
  "inference:finalizeLastPendingHtml",
  "inference:finalizeLastPendingImage",
  "inference:finalizeLastPendingThought",
  "inference:promoteStreamingArtifactToFull",
  "inference:setAssistantStats",
]);

/** Internal saves that name a message but aren't a turn adding to its reply.
 *  One can be listed here before the pull request that adds it has merged. */
const NOT_A_TURN_SAVE: Record<string, string> = {
  "aiPlans/runOut:move": "starts over a reply that has shown nothing, never adds to one (aiPlans/runOutLifecycle.test.ts)",
  "compaction:applyCompactionResult": "the message only marks where the chat's summary ends",
  "lockedThreads:beat": "locked chats run their own turn (lockedInference.ts)",
  "lockedThreads:failTurn": "locked chats run their own turn (lockedInference.ts)",
  "lockedThreads:recordTurnCost": "locked chats run their own turn (lockedInference.ts)",
  "memory:recordMemories": "nothing calls it",
  "storeSearch/card:fill": "the person pressed Search on a card, often long after the reply ended",
  "storeSearch/card:start": "the person pressed Search on a card, often long after the reply ended",
  "unusedData:resetFailedReplies": "started by hand, and only for replies that have failed",
  "usageLedger:openCharge": "a charge for work already done",
};

type How = { namesItsRun?: boolean; deleted?: boolean };

/** What one save does to `reply` when the turn behind OWN_RUN makes it. */
async function tryOne(name: string, reply: Reply, { namesItsRun = true, deleted = false }: How = {}) {
  const { t, ids, saved } = await chatWith(reply);
  if (deleted) await t.run((ctx) => ctx.db.delete(ids.assistantId));
  const before = await saved();
  const run = name === "inference:finalizeLastPendingImage" ? "expectedStreamId" : "streamId";
  const message = name === "html:createStreamingHtml" ? "createdByMessageId" : "assistantId";
  await t
    .mutation(makeFunctionReference<"mutation">(name), {
      [message]: ids.assistantId,
      ...(namesItsRun ? { [run]: OWN_RUN } : {}),
      ...SAVES[name]!(ids),
    })
    .catch((error: Error) => {
      // Without its reply, a save may fail however it likes.
      if (!deleted) expect(error.message, name).toContain("This reply has ended.");
    });
  return { before, after: await saved() };
}
type Tried = Awaited<ReturnType<typeof tryOne>>;

/** The saves that did something they shouldn't have. */
async function offenders(names: string[], wrong: (tried: Tried, name: string) => boolean, ...how: [Reply, How?]) {
  const found: string[] = [];
  for (const name of names) if (wrong(await tryOne(name, ...how), name)) found.push(name);
  return found;
}

const changed = ({ before, after }: Tried) => JSON.stringify(before) !== JSON.stringify(after);
/** A reply that ended may only lose or settle cards, or note what it cost. */
const grew = ({ before, after }: Tried) => {
  const { reply: was, ...hadMade } = before;
  const { reply: is, ...hasMade } = after;
  return (
    is.status !== was.status ||
    is.content !== was.content ||
    is.attachments?.length !== was.attachments?.length ||
    is.phases!.length > was.phases!.length ||
    JSON.stringify(hasMade) !== JSON.stringify(hadMade)
  );
};
const undoesAnEnding = (tried: Tried, name: string) => (TIDY_UP.has(name) ? grew(tried) : changed(tried));

// The painting job a save can start must not run here.
beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

test("each save does something while its reply is running", async () => {
  const running: Reply = { status: "streaming", streamId: OWN_RUN };
  expect(await offenders(Object.keys(SAVES), (tried) => !changed(tried), running)).toEqual([]);
});

test.each(["stopped", "complete", "error"] as const)("a reply that ended as %s gains nothing", async (status) => {
  expect(await offenders(Object.keys(SAVES), undoesAnEnding, { status, streamId: OWN_RUN })).toEqual([]);
});

test.each([
  ["Try again replaced", "run-2"],
  // A locked chat starts its reply over without a stream.
  ["a locked chat replaced", undefined],
])("a run that %s can't touch the new one", async (_name, streamId) => {
  expect(await offenders(Object.keys(SAVES), changed, { status: "streaming", streamId })).toEqual([]);
});

test("the turn behind a deleted reply changes nothing in the chat", async () => {
  expect(await offenders(Object.keys(SAVES), changed, { status: "stopped", streamId: OWN_RUN }, { deleted: true })).toEqual([]);
});

test("a turn from before the release can't undo a Stop either", async () => {
  // It names no run. Starting a picture always did.
  const names = Object.keys(SAVES).filter((name) => name !== "inference:beginImageGeneration");
  expect(await offenders(names, undoesAnEnding, { status: "stopped", streamId: OWN_RUN }, { namesItsRun: false })).toEqual([]);
});

test("the list has every internal save that names a message", async () => {
  const found: string[] = [];
  for (const [path, load] of Object.entries(modules)) {
    if (path.includes("_generated") || path.split("/").at(-1)!.split(".").length > 2) continue;
    for (const [name, value] of Object.entries((await load()) as Record<string, unknown>)) {
      const fn = value as { isMutation?: boolean; isInternal?: boolean; exportArgs?: () => string } | null;
      if (!fn?.isMutation || !fn.isInternal || !fn.exportArgs) continue;
      if (fn.exportArgs().includes('"tableName":"messages"')) found.push(`${path.slice("/convex/".length, -".ts".length)}:${name}`);
    }
  }
  expect(found.filter((name) => !(name in NOT_A_TURN_SAVE)).sort()).toEqual(Object.keys(SAVES).sort());
}, 30_000);
