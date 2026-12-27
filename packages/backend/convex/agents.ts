import { ConvexError, v } from "convex/values";

import type { Doc, Id } from "./_generated/dataModel";
import { type MutationCtx, type QueryCtx } from "./_generated/server";
import {
  AGENT_LIMITS,
  AgentSpecError,
  isStarterKey,
  normalizeAgentSpec,
  type AgentSpecInput,
  type ResolvedAgent,
} from "./agentKit/spec";
import { voidOpenApprovalsForThread } from "./agentApprovals";
import { agentRevision } from "./agentKit/binding";
import { STARTER_AGENTS, findStarterAgent } from "./agentKit/starters";
import { agentInputFields } from "./agentKit/validators";
import { activeMembershipFor, mutation, query } from "./membership/guard";
import { canUseThread } from "./sharing/threadAccess";
import { rightsFor, turnedOffText } from "./workspaceModules";

/* Agents: saved recipes a chat can run "as" (agentKit/spec.ts). Starter
   agents are code constants everyone shares; a user's own agents are rows
   only they can read, change or run. A chat picks its agent through
   threads.agentId, and the stream resolves it with resolveAgentForUser on
   every turn, so a deleted or foreign agent simply stops applying.

   A workspace admin can turn Agents off for a member (workspaceModules.ts).
   Reads then answer as if there were no agents, because their chats carry on
   as the plain assistant, and changes are refused. Nothing is deleted, so it
   all comes back when Agents is turned on again. */

/** False for anyone without a seat: no admin decides for them. */
async function agentsTurnedOff(ctx: QueryCtx | MutationCtx, userId: string): Promise<boolean> {
  const seat = await activeMembershipFor(ctx, userId);
  return seat !== null && !(await rightsFor(ctx, seat)).agents;
}

// Plain text, unlike requireModule: the chat and the Agents page show the
// words of an error only when they are all it holds.
async function refuseWhenTurnedOff(ctx: QueryCtx | MutationCtx, userId: string): Promise<void> {
  if (await agentsTurnedOff(ctx, userId)) throw new ConvexError(turnedOffText("agents"));
}

/** Whoever is about to change an agent, or which one a chat runs as. */
async function requireAgentsUser(ctx: MutationCtx): Promise<string> {
  const identity = await ctx.auth.getUserIdentity();
  if (!identity) throw new ConvexError("Sign in to use agents.");
  await refuseWhenTurnedOff(ctx, identity.subject);
  return identity.subject;
}

function toResolved(row: Doc<"agents">): ResolvedAgent {
  return {
    key: row._id,
    source: "user",
    version: row.version,
    name: row.name,
    ...(row.description ? { description: row.description } : {}),
    instructions: row.instructions,
    tools: row.tools,
    skills: row.skills,
    permissions: row.permissions,
    trigger: row.trigger,
  };
}

/**
 * The agent behind `key` if `userId` may run it: any starter, or one of
 * their own rows. Null for anything else, including someone else's agent,
 * agents that were deleted, and all of them while Agents is turned off. A
 * plain helper so inference.ts can fold it into the turn's single query.
 */
export async function resolveAgentForUser(
  ctx: QueryCtx | MutationCtx,
  userId: string,
  key: string | undefined,
): Promise<ResolvedAgent | null> {
  if (!key || (await agentsTurnedOff(ctx, userId))) return null;
  if (isStarterKey(key)) return findStarterAgent(key);
  const id = ctx.db.normalizeId("agents", key);
  if (!id) return null;
  const row = await ctx.db.get(id);
  if (!row || row.userId !== userId) return null;
  return toResolved(row);
}

/**
 * The agent behind `key` plus its recipe revision (agentKit/binding.ts), for
 * binding approvals. Null exactly when resolveAgentForUser would be.
 */
export async function resolveAgentBinding(
  ctx: QueryCtx | MutationCtx,
  userId: string,
  key: string | undefined,
): Promise<{ agent: ResolvedAgent; revision: string } | null> {
  if (!key || (await agentsTurnedOff(ctx, userId))) return null;
  if (isStarterKey(key)) {
    const agent = findStarterAgent(key);
    return agent ? { agent, revision: await agentRevision(agent) } : null;
  }
  const id = ctx.db.normalizeId("agents", key);
  if (!id) return null;
  const row = await ctx.db.get(id);
  if (!row || row.userId !== userId) return null;
  const agent = toResolved(row);
  return { agent, revision: await agentRevision(agent, row.updatedAt) };
}

/** Same as resolveAgentForUser, but a miss is the caller's error. */
export async function requireAgentForUser(
  ctx: QueryCtx | MutationCtx,
  userId: string,
  key: string,
): Promise<ResolvedAgent> {
  const agent = await resolveAgentForUser(ctx, userId, key);
  if (agent) return agent;
  await refuseWhenTurnedOff(ctx, userId);
  throw new ConvexError("That agent doesn't exist anymore.");
}

async function requireOwnedAgent(
  ctx: MutationCtx,
  userId: string,
  id: Id<"agents">,
): Promise<Doc<"agents">> {
  const row = await ctx.db.get(id);
  if (!row || row.userId !== userId) {
    throw new ConvexError("That agent doesn't exist anymore.");
  }
  return row;
}

function normalizeOrThrow(input: AgentSpecInput) {
  try {
    return normalizeAgentSpec(input);
  } catch (error) {
    if (error instanceof AgentSpecError) throw new ConvexError(error.message);
    throw error;
  }
}

async function listOwnRows(ctx: QueryCtx | MutationCtx, userId: string) {
  return await ctx.db
    .query("agents")
    .withIndex("by_user", (q) => q.eq("userId", userId))
    .take(AGENT_LIMITS.perUser + 1);
}

/** Starter agents plus the signed-in user's own, newest first. Signed-out
 *  visitors still see the starters. Someone whose admin turned Agents off
 *  sees none, which also clears an agent they had picked for a new chat. */
export const listAgents = query({
  args: {},
  handler: async (ctx) => {
    const identity = await ctx.auth.getUserIdentity();
    if (identity && (await agentsTurnedOff(ctx, identity.subject))) return { starters: [], mine: [] };
    const mine = identity
      ? (await listOwnRows(ctx, identity.subject))
          .sort((a, b) => b.createdAt - a.createdAt)
          .map((row) => ({ ...toResolved(row), updatedAt: row.updatedAt }))
      : [];
    return { starters: [...STARTER_AGENTS], mine };
  },
});

/** One agent by key, if the caller may run it. */
export const getAgent = query({
  args: { key: v.string() },
  handler: async (ctx, { key }) => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) return isStarterKey(key) ? findStarterAgent(key) : null;
    return await resolveAgentForUser(ctx, identity.subject, key);
  },
});

/** Save a new agent. */
export const createAgent = mutation({
  args: agentInputFields,
  handler: async (ctx, args): Promise<Id<"agents">> => {
    const userId = await requireAgentsUser(ctx);
    const existing = await listOwnRows(ctx, userId);
    if (existing.length >= AGENT_LIMITS.perUser) {
      throw new ConvexError(
        `You can have up to ${AGENT_LIMITS.perUser} agents. Delete one first.`,
      );
    }
    const spec = normalizeOrThrow(args);
    const now = Date.now();
    return await ctx.db.insert("agents", {
      userId,
      ...spec,
      createdAt: now,
      updatedAt: now,
    });
  },
});

/** Replace an agent's recipe. Starters can't be edited; copy one instead. */
export const updateAgent = mutation({
  args: {
    id: v.id("agents"),
    // The version the form opened. Tabs loaded before this existed don't send it.
    expectedUpdatedAt: v.optional(v.number()),
    ...agentInputFields,
  },
  handler: async (ctx, { id, expectedUpdatedAt, ...input }) => {
    const userId = await requireAgentsUser(ctx);
    const row = await requireOwnedAgent(ctx, userId, id);
    if (expectedUpdatedAt !== undefined && expectedUpdatedAt !== row.updatedAt) {
      throw new ConvexError(
        "This agent changed since you opened it. Open it again to see the latest.",
      );
    }
    const spec = normalizeOrThrow(input);
    await ctx.db.replace(id, {
      userId,
      ...spec,
      createdAt: row.createdAt,
      updatedAt: Date.now(),
    });
    return null;
  },
});

/** Delete an agent. Chats that ran as it fall back to the plain assistant. */
export const removeAgent = mutation({
  args: { id: v.id("agents") },
  handler: async (ctx, { id }) => {
    const userId = await requireAgentsUser(ctx);
    await requireOwnedAgent(ctx, userId, id);
    await ctx.db.delete(id);
    return null;
  },
});

/** Run an existing chat as an agent, or (null) as the plain assistant. */
export const setThreadAgent = mutation({
  args: {
    threadId: v.id("threads"),
    agentKey: v.union(v.string(), v.null()),
  },
  handler: async (ctx, { threadId, agentKey }) => {
    const userId = await requireAgentsUser(ctx);
    const thread = await ctx.db.get(threadId);
    // Choosing the agent changes how the chat runs: owner only ("manage").
    if (!thread || !(await canUseThread(ctx, thread, userId, "manage"))) {
      throw new ConvexError("Chat not found.");
    }
    const nextKey =
      agentKey === null ? undefined : (await requireAgentForUser(ctx, userId, agentKey)).key;
    if (nextKey === thread.agentId) return null;
    // Anything approved (or awaiting approval) under the old setup must not
    // run under the new one, even if the chat later switches back.
    await voidOpenApprovalsForThread(ctx, threadId);
    await ctx.db.patch(threadId, { agentId: nextKey });
    return null;
  },
});

/** The agent a chat runs as, for its header and composer. Null for the plain
 *  assistant, someone else's chat, or an agent that no longer exists. */
export const threadAgent = query({
  args: { threadId: v.id("threads") },
  handler: async (ctx, { threadId }) => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) return null;
    const thread = await ctx.db.get(threadId);
    if (!thread || !(await canUseThread(ctx, thread, identity.subject, "read"))) return null;
    const agent = await resolveAgentForUser(
      ctx,
      identity.subject,
      thread.agentId,
    );
    if (!agent) return null;
    return {
      key: agent.key,
      name: agent.name,
      source: agent.source,
      mode: agent.permissions.mode,
    };
  },
});
