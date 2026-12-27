import { afterEach, beforeEach, describe } from "bun:test";

import type { Id } from "../../convex/_generated/dataModel";
import { BINDING_READ_ALLOWLIST } from "../../convex/agentKit/policy";
import { encryptSecret } from "../../convex/inference/crypto";
import type { Backend } from "./lib/backend";
import { EMPTY, runCases, type Case } from "./lib/cases";
import { LOCK, LOCKED, raiseCard, SEALED, sealedBodies, seedChat, seedServer, seedVisual } from "./lib/rows";
import { stable } from "./lib/world";

/* Functions that take the id of one person's row. Each is called with
   arguments that work for the row's owner, so everyone else's refusal is
   about who they are and nothing else. */

const chats: Case[] = [
  {
    key: "messages:sendUserMessage",
    args: async (t) => ({ threadId: (await seedChat(t, "victim")).threadId, content: "And the freezer?" }),
    allowed: ["victim"],
    changes: ["messages: added", "threads: changed"],
    refusal: "Thread not found",
  },
  {
    key: "messages:getStreamBody",
    args: async (t) => ({ streamId: (await seedChat(t, "victim")).streamId }),
    allowed: ["victim"],
    shows: ["messages.reply"],
    refusal: "Stream not found",
  },
  {
    key: "compaction:compactThread",
    args: async (t) => ({ threadId: (await seedChat(t, "victim")).threadId }),
    allowed: ["victim"],
    schedules: ["compaction:runCompaction"],
    refusal: "Thread not found",
  },
  {
    key: "threads:purgeIncognito",
    args: async (t) => ({
      threadId: (await seedChat(t, "victim", { thread: { incognito: true } })).threadId,
    }),
    allowed: ["victim"],
    changes: ["messages: removed", "threads: removed"],
    refusal: 'returned {"purged":0}',
  },
  {
    key: "lockedThreads:lockThread",
    args: async (t) => {
      const { threadId } = await seedChat(t, "victim");
      return { threadId, lock: LOCK, lockedTitle: SEALED, bodies: await sealedBodies(t, threadId) };
    },
    allowed: ["victim"],
    changes: ["messages: changed", "threads: changed"],
    refusal: "Thread not found",
  },
  {
    key: "lockedThreads:removeLock",
    args: async (t) => {
      const { threadId } = await seedChat(t, "victim", LOCKED);
      return { threadId, title: "Walk-in cooler", bodies: await sealedBodies(t, threadId) };
    },
    allowed: ["victim"],
    changes: ["messages: changed", "threads: changed"],
    refusal: "Thread not found",
  },
  {
    key: "lockedThreads:transcriptRevisionFor",
    args: async (t) => {
      const thread = { ...LOCKED.thread, transcriptRevision: 3 };
      return { threadId: (await seedChat(t, "victim", { ...LOCKED, thread })).threadId };
    },
    allowed: ["victim"],
    gives: "returned 3",
    refusal: EMPTY,
  },
  {
    key: "agentApprovals:decideApproval",
    args: async (t) => ({ approvalId: (await raiseCard(t, "victim")).approvalId, decision: "approved" }),
    allowed: ["victim"],
    changes: ["agentApprovals: changed", "messages: added"],
    refusal: "That approval request doesn't exist.",
  },
];

runCases("chats", chats);

/** How an action that answers instead of throwing refuses. */
const unavailable = (error: string, rest = {}) => `returned ${stable({ ok: false, error, ...rest })}`;

const ADDRESS = "https://tools.authz.test/mcp";
const ownServer = (t: Backend) => seedServer(t, "victim", { url: ADDRESS, composio: undefined });

const integrations: Case[] = [
  {
    key: "integrations:scanTools",
    args: async (t, { rows }) => {
      const scanFlowId = rows.integrationScanFlows as Id<"integrationScanFlows">;
      const accessTokenCipher = await encryptSecret("authz-placeholder");
      await t.run((ctx) => ctx.db.patch(scanFlowId, { url: ADDRESS, status: "connected", accessTokenCipher }));
      return { url: ADDRESS, scanFlowId };
    },
    allowed: ["victim"],
    reaches: ["tools.authz.test"],
    refusal: unavailable("That sign-in has expired. Connect again.", { tools: [] }),
  },
  {
    key: "mcpServers:testConnection",
    args: async (t) => ({ id: await ownServer(t), url: ADDRESS }),
    allowed: ["victim"],
    reaches: ["tools.authz.test"],
    refusal: "That server doesn't exist anymore.",
  },
  {
    key: "mcpOAuthFlow:startOAuth",
    args: async (t) => ({ id: await ownServer(t) }),
    allowed: ["victim"],
    reaches: ["tools.authz.test"],
    refusal: "That server doesn't exist anymore.",
  },
  {
    key: "connectors/flow:reconnect",
    args: async (t) => ({ serverId: await seedServer(t, "victim") }),
    allowed: ["victim"],
    reaches: ["backend.composio.dev"],
    refusal: "That connector isn't yours to connect.",
  },
  {
    key: "integrationStore:startComposioConnect",
    args: async (t) => ({ id: await seedServer(t, "victim") }),
    allowed: ["victim"],
    reaches: ["backend.composio.dev"],
    refusal: "That connector isn't yours to connect.",
  },
];

runCases("integrations", integrations);

const SOURCE = { integration: "Books", tool: "list_invoices" };

const liveData: Case[] = [
  {
    key: "artifactData:runBinding",
    args: async (t) => {
      await seedServer(t, "victim");
      const { threadId } = await seedChat(t, "victim");
      const bindings = [{ id: "invoices", ...SOURCE }];
      return { htmlId: await seedVisual(t, "victim", threadId, { bindings }), bindingId: "invoices" };
    },
    allowed: ["victim"],
    reaches: ["backend.composio.dev"],
    refusal: unavailable("This artifact isn't available anymore."),
  },
  {
    key: "artifactData:runChartBinding",
    args: async (t) => {
      await seedServer(t, "victim");
      const binding = { ...SOURCE, categoryField: "status", aggregate: "count" as const };
      const series = [{ name: "count", values: [1] }];
      const chart = { type: "bar" as const, title: "Open invoices", series, binding };
      const { replyId } = await seedChat(t, "victim", { reply: { phases: [{ kind: "chart", chart }] } });
      return { messageId: replyId, phaseIndex: 0 };
    },
    allowed: ["victim"],
    reaches: ["backend.composio.dev"],
    refusal: unavailable("This chart's data source isn't available."),
  },
];

/* A visual reads live data only through tools on an audited list. One is
   added to it here, so the owner's read goes out. */
describe("live data in a visual", () => {
  const audited = BINDING_READ_ALLOWLIST as Record<string, readonly string[]>;
  beforeEach(() => {
    audited.books = [SOURCE.tool];
  });
  afterEach(() => {
    delete audited.books;
  });

  runCases("live data", liveData);
});
