import { api, internal } from "../../../convex/_generated/api";
import type { Doc, Id } from "../../../convex/_generated/dataModel";
import { mcpServerRevision, sha256Hex } from "../../../convex/agentKit/binding";
import { PLAIN_CHAT_APPROVAL_KEY } from "../../../convex/agentKit/policy";
import { STARTER_AGENTS } from "../../../convex/agentKit/starters";
import { resolveAgentBinding } from "../../../convex/agents";
import { defineArea } from "../lib/cases";
import { addRunningReply } from "../lib/chat";
import { NOW, PARTS_APP_URL } from "../lib/world";

const RECIPE = {
  name: "Parts buyer", instructions: "Order what the repair needs.", tools: { builtin: ["documents"], integrations: ["Parts desk"] },
  skills: ["Checklists"], permissions: { mode: "ask_before_actions" }, trigger: { kind: "chat" },
} as const;
const DESCRIPTION = "Orders parts, and asks first.";

/** What the agent wants to do. The same at both companies, so only ids and keys tell them apart. */
const CALL = { tool: "create_order", arguments: '{"part":"fan motor"}' };
const ACTION = { ...CALL, integration: "Parts desk" };
const FROM_THE_TURN = { ownOnly: ["userId"] };
const CURRENT_VALUES = '[{"path":["part"],"value":"filter"}]';
const PARTIAL_CALL = { tool: "update_order", arguments: '{"changes":{"quantity":2},"orderId":5}' };
const INPUT_SCHEMA = '{"type":"object","required":["changes","orderId"]}';
const PARTIAL = { changes: "changes", inputSchema: INPUT_SCHEMA, fields: ["quantity"] };

/** Agents, and the actions they may take only once someone says yes. */
export const agents = defineArea({
  files: ["agents", "agentApprovals", "agentFieldApprovals"],

  async seed(ctx, side) {
    const { tag, workspaceId, me, thread } = side;
    const { audience } = (await ctx.db.get(thread))!;
    const own = { userId: me.userId, createdAt: NOW, updatedAt: NOW };
    const recipe = { ...RECIPE, tools: { ...RECIPE.tools, builtin: [...RECIPE.tools.builtin], integrations: [...RECIPE.tools.integrations] }, skills: [...RECIPE.skills] };
    const addAgent = (name: string) => ctx.db.insert("agents", { ...own, ...recipe, version: 1, name: `${tag} ${name}` });
    const agent = await addAgent("parts buyer");
    const otherAgent = await addAgent("scheduler");
    const addChat = (title: string, agentId?: string) =>
      ctx.db.insert("threads", { ...own, title: `${title}, ${me.name}`, workspaceId, audience, agentId });

    const server = await ctx.db.insert("mcpServers", { ...own, name: "Parts desk", url: PARTS_APP_URL, enabled: true });
    const serverRevision = await mcpServerRevision((await ctx.db.get(server))!);
    const agentRevision = (await resolveAgentBinding(ctx, me.userId, agent))!.revision;

    /** A request, and its card on the reply that asked. */
    const ask = async (threadId: Id<"threads">, assistantId: Id<"messages">, fields: Partial<Doc<"agentApprovals">>) => {
      const approvalId = await ctx.db.insert("agentApprovals", {
        userId: me.userId, threadId, assistantId, agentKey: agent, agentRevision, agentName: `${tag} parts buyer`, serverId: server,
        serverRevision, ...ACTION, argsHash: await sha256Hex(ACTION.arguments), status: "pending", createdAt: NOW, ...fields,
      });
      const { phases = [] } = (await ctx.db.get(assistantId))!;
      await ctx.db.patch(assistantId, { phases: [...phases, { kind: "approval", approvalId }] });
      return approvalId;
    };

    // The reply that asked is done, so a yes starts the next one at once.
    const idleChat = await addChat("Fan motor", agent);
    const { running: asked } = await addRunningReply(ctx, side, idleChat);
    await ctx.db.patch(asked, { status: "complete" });
    const waiting = await ask(idleChat, asked, {});
    const partialCall = { ...PARTIAL_CALL, argsHash: await sha256Hex(PARTIAL_CALL.arguments) };
    const waitingForFields = await ask(idleChat, asked, { ...partialCall, partialApproval: PARTIAL });

    const chat = await addChat("Compressor", agent);
    const { running, streamId } = await addRunningReply(ctx, side, chat);
    const approved = await ask(chat, running, { status: "approved", decidedAt: NOW });
    const approvedWithCurrent = await ask(chat, running, { status: "approved", decidedAt: NOW, currentValues: CURRENT_VALUES });
    const approvedFields = await ask(chat, running, {
      ...partialCall, status: "approved", decidedAt: NOW, continuationStreamId: streamId,
      partialApproval: { ...PARTIAL, selection: { fields: ["quantity"], arguments: PARTIAL_CALL.arguments } },
    });
    const sending = await ask(chat, running, { status: "used", decidedAt: NOW, usedAt: NOW, continuationStreamId: streamId });

    // Everyone has the starters, so only the chat itself can close this one.
    const starterChat = await addChat("Thermostat", STARTER_AGENTS[0]!.key);

    const plainChat = await addChat("Gasket");
    const plain = await addRunningReply(ctx, side, plainChat);
    const askedAs = `${tag}-call`;
    await ask(plainChat, plain.running, { agentKey: PLAIN_CHAT_APPROVAL_KEY, agentRevision: undefined, idempotencyKey: askedAs });

    return {
      agent, otherAgent, server, serverRevision, waiting, waitingForFields, chat, starterChat, running,
      approved, approvedWithCurrent, approvedFields, sending,
      plainChat, plainReply: plain.running, plainStream: plain.streamId, askedAs,
    };
  },

  cases: (on) => [
    on.query(api.agents.listAgents, () => ({})),
    on.query(api.agents.getAgent, (side) => ({ key: side.agent }), {
      acmeGets: (answer) => (answer as { name: string }).name === "acme parts buyer",
    }),
    on.mutation(api.agents.createAgent, () => ({ ...RECIPE, description: DESCRIPTION })),
    on.mutation(api.agents.createAgent, () => RECIPE, { when: "without a description" }),
    on.mutation(api.agents.updateAgent, (side) => ({ ...RECIPE, id: side.agent, description: DESCRIPTION, expectedUpdatedAt: NOW })),
    on.mutation(api.agents.updateAgent, (side) => ({ ...RECIPE, id: side.agent }), { when: "without a description" }),
    on.mutation(api.agents.removeAgent, (side) => ({ id: side.agent })),
    on.query(api.agents.threadAgent, (side) => ({ threadId: side.chat })),
    on.query(api.agents.threadAgent, (side) => ({ threadId: side.starterChat }), {
      when: "running as a starter", acmeGets: (answer) => (answer as { key: string }).key === STARTER_AGENTS[0]!.key,
    }),
    on.mutation(api.agents.setThreadAgent, (side) => ({ threadId: side.chat, agentKey: side.otherAgent })),

    on.mutation(api.agentApprovals.decideApproval, (side) => ({ approvalId: side.waiting, decision: "approved" }), { when: "a yes" }),
    on.mutation(api.agentApprovals.decideApproval, (side) => ({ approvalId: side.waiting, decision: "denied" }), { when: "a no" }),
    on.mutation(api.agentFieldApprovals.approveFields, (side) => ({
      approvalId: side.waitingForFields, decision: "approved", approvedFields: ["quantity"],
    }), { when: "one selected field" }),
    on.mutation(
      internal.agentApprovals.requestApproval,
      (side) => ({
        ...PARTIAL_CALL, integration: ACTION.integration, userId: side.me.userId, threadId: side.chat,
        assistantId: side.running, agentKey: side.agent, serverId: side.server, serverRevision: side.serverRevision,
        inputSchema: INPUT_SCHEMA,
      }),
      { ...FROM_THE_TURN, when: "with an app input schema" },
    ),
    on.mutation(
      internal.agentApprovals.requestApproval,
      (side) => ({
        ...ACTION, userId: side.me.userId, threadId: side.chat, assistantId: side.running, agentKey: side.agent,
        serverId: side.server, serverRevision: side.serverRevision, currentValues: CURRENT_VALUES,
      }),
      { ...FROM_THE_TURN, when: "for an agent" },
    ),
    on.mutation(
      internal.agentApprovals.requestApproval,
      (side) => ({
        ...ACTION, userId: side.me.userId, threadId: side.plainChat, assistantId: side.plainReply, streamId: side.plainStream,
        agentKey: PLAIN_CHAT_APPROVAL_KEY, serverId: side.server, serverRevision: side.serverRevision, idempotencyKey: side.askedAs,
        approvalContinuation: side.sending, actions: ["Create order"], wording: ["named"], appSays: { title: "New order" },
        contentOffset: 4, onlyReads: true, ranBefore: true,
      }),
      { ownOnly: ["userId", "streamId", "approvalContinuation"], when: "a second time, in a chat with no agent" },
    ),
    on.mutation(
      internal.agentApprovals.consumeApproval,
      (side) => ({
        ...PARTIAL_CALL, userId: side.me.userId, threadId: side.chat, approvalId: side.approvedFields, agentKey: side.agent,
        serverId: side.server, serverRevision: side.serverRevision, inputSchema: INPUT_SCHEMA,
      }),
      { ...FROM_THE_TURN, when: "with a selected field and input schema" },
    ),
    on.mutation(
      internal.agentApprovals.consumeApproval,
      (side) => ({
        ...CALL, userId: side.me.userId, threadId: side.chat, approvalId: side.approved, agentKey: side.agent,
        serverId: side.server, serverRevision: side.serverRevision,
      }),
      FROM_THE_TURN,
    ),
    on.mutation(
      internal.agentApprovals.consumeApproval,
      (side) => ({
        ...CALL, userId: side.me.userId, threadId: side.chat, approvalId: side.approvedWithCurrent, agentKey: side.agent,
        serverId: side.server, serverRevision: side.serverRevision, now: NOW, currentValues: CURRENT_VALUES,
      }),
      { ...FROM_THE_TURN, when: "at a given time" },
    ),
    on.mutation(
      internal.agentApprovals.approvalStillBound,
      (side) => ({ userId: side.me.userId, approvalId: side.sending }),
      { ...FROM_THE_TURN, acmeGets: (answer) => answer === null },
    ),
  ],

  exempt: {
    "agentApprovals:recordApprovalOutcome": "Internal. The turn passes the approval it has just used.",
    "agentApprovals:continueAfterApproval": "Internal. Only for approvals given before there was a queue, and it starts what waits in that approval's own chat.",
    "agentApprovals:pruneExpiredApprovals": "Internal. Drops every request whose time is over, whoever it belongs to.",
  },
});
