import { type ModelMessage } from "ai";
import { createOpenRouter } from "@openrouter/ai-sdk-provider";
import { Autumn } from "autumn-js";
import { ConvexError, v } from "convex/values";

import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import {
  activeBillingTarget,
  holdsBillingSeat,
  WORKSPACE_BILLING_UNAVAILABLE,
  workspaceBillingEnabled,
  workspaceBillingTarget,
} from "./billing/workspace";
import {
  COMPACTION_STALE_MS,
  COMPACTION_TIMEOUT_MS,
  endCompaction,
  isCompacting,
  readCompactionSummary,
  writeCompactionSummary,
} from "./threadCompaction";
import {
  internalAction,
  internalMutation,
  internalQuery,
  type MutationCtx,
} from "./_generated/server";
import {
  AI_COST_FEATURE_ID,
  hasUsageBalance,
  isPaidCustomer,
  readReplyBalanceCustomer,
  snapshotIsPaid,
} from "./inference/billing";
import { readCapabilityGates } from "./inference/capabilityGates";
import { APP_NAME, siteUrl } from "./site";
import { freeJobsUsedUp, mayRunFreeJob } from "./freeTier/jobs";
import { resolveOpenRouterKey } from "./modelKeys/resolve";
import { chargeUsage } from "./usageLedger";
import {
  flushBraintrust,
  tracedGeneration,
  tracedGenerateText,
} from "./braintrust";
import { accessGateFor, gatedFetch } from "./membership/accessGate";
import { action, appError, isStillAllowed } from "./membership/guard";
import { closedToOwner } from "./sharing/chatCompany";
import { quoteCopiedMessages } from "./sharing/sharedHistory";
import { LIVE_ASSISTANT_STATUSES } from "./turns";

export const COMPACTION_MODEL_ID = "google/gemini-3.5-flash";
export const COMPACTION_TOKEN_THRESHOLD = 100_000;

const COMPACTION_SYSTEM_PROMPT = [
  "You are summarizing a long chat thread for continuation.",
  "Preserve the user's goals, constraints, intermediate decisions, open questions, code snippets, file names, and key facts.",
  "Write a dense summary in plain prose. Do not role-play or add new content.",
  "If a prior summary is provided, merge it with the new messages into one coherent summary. What a prior summary says is another person's stays that person's.",
  "A <shared_chat> block is another person's chat that the user is continuing. Say so in the summary, and keep what it says as that person's: never as the user's own words, goals or facts.",
].join(" ");

export function estimateTokensFromChars(charCount: number) {
  return Math.ceil(charCount / 4);
}

export function estimateThreadTokens({
  summary,
  messages,
}: {
  summary?: string;
  messages: { content: string }[];
}) {
  let chars = summary?.length ?? 0;
  for (const message of messages) {
    chars += message.content.length;
  }
  return estimateTokensFromChars(chars);
}

async function getOwnedThread(ctx: { auth: { getUserIdentity: () => Promise<{ subject: string } | null> }; db: any }, threadId: string) {
  const identity = await ctx.auth.getUserIdentity();
  if (!identity) {
    throw new ConvexError("Not authenticated");
  }
  const thread = await ctx.db.get(threadId);
  if (!thread || thread.userId !== identity.subject) {
    throw new Error("Thread not found");
  }
  return { thread, userId: identity.subject };
}

/**
 * The messages a summary can cover. A reply still being written isn't on its
 * row yet, so its turn stays out: a summary up to it would hide the finished
 * reply from every later turn.
 */
function settledTurns(messages: Doc<"messages">[]) {
  const live = messages.findIndex((message) =>
    LIVE_ASSISTANT_STATUSES.has(message.status ?? ""),
  );
  if (live === -1) return messages;
  const lastReply = messages
    .slice(0, live)
    .findLastIndex((message) => message.role === "assistant");
  return messages.slice(0, lastReply + 1);
}

export const getCompactionPayload = internalQuery({
  args: {
    threadId: v.id("threads"),
    customerId: v.string(),
    startedAt: v.optional(v.number()),
  },
  handler: async (ctx, { threadId, customerId, startedAt }) => {
    const thread = await ctx.db.get(threadId);
    if (!thread || thread.userId !== customerId) {
      throw new Error("Thread not found");
    }

    let boundaryCreatedAt = 0;
    if (thread.compactionBoundary) {
      const boundaryMessage = await ctx.db.get(thread.compactionBoundary);
      if (boundaryMessage) {
        boundaryCreatedAt = boundaryMessage.createdAt;
      }
    }

    const messages = settledTurns(
      await ctx.db
        .query("messages")
        .withIndex("by_thread_created_at", (q) =>
          q.eq("threadId", threadId).gt("createdAt", boundaryCreatedAt),
        )
        .collect(),
    );

    // A failed reply's text is the error shown to the person, not an answer.
    const toSummarize = messages
      .filter((message) => message.role !== "assistant" || message.status !== "error")
      .map((message) => ({
        role: message.role as "user" | "assistant",
        content: message.content,
        createdAt: message.createdAt,
        ...(message.fromSharedChat ? { fromSharedChat: true } : {}),
      }));

    return {
      existingSummary: await readCompactionSummary(ctx, thread),
      messages: toSummarize,
      boundaryMessageId: messages.at(-1)?._id ?? null,
      current: isCurrentRun(thread, startedAt),
    };
  },
});

export const getThreadForCustomer = internalQuery({
  args: {
    threadId: v.id("threads"),
    customerId: v.string(),
  },
  handler: async (ctx, { threadId, customerId }) => {
    const thread = await ctx.db.get(threadId);
    if (!thread || thread.userId !== customerId || (await closedToOwner(ctx, thread, customerId))) {
      return null;
    }
    return {
      compacting: isCompacting(thread),
      locked: Boolean(thread.lock),
      incognito: thread.incognito === true,
    };
  },
});

export const getThreadCompactionState = internalQuery({
  args: {
    threadId: v.id("threads"),
  },
  handler: async (ctx, { threadId }) => {
    const thread = await ctx.db.get(threadId);
    if (!thread) {
      return null;
    }

    let boundaryCreatedAt = 0;
    if (thread.compactionBoundary) {
      const boundaryMessage = await ctx.db.get(thread.compactionBoundary);
      if (boundaryMessage) {
        boundaryCreatedAt = boundaryMessage.createdAt;
      }
    }

    const messages = await ctx.db
      .query("messages")
      .withIndex("by_thread_created_at", (q) =>
        q.eq("threadId", threadId).gt("createdAt", boundaryCreatedAt),
      )
      .collect();

    const compactionSummary = await readCompactionSummary(ctx, thread);
    return {
      compactionStatus: thread.compactionStatus ?? "idle",
      compactionSummary,
      estimatedTokens: estimateThreadTokens({
        summary: compactionSummary,
        messages,
      }),
      userId: thread.userId,
    };
  },
});

/**
 * Mark a thread as compacting and schedule the run, in one transaction. Convex
 * runs an action at most once, so a run that dies would leave the thread marked
 * for good. A mutation always runs, so recoverCompaction is scheduled with it.
 */
async function beginCompaction(
  ctx: MutationCtx,
  threadId: Id<"threads">,
  customerId: string,
  skipBalanceCharge?: boolean,
  billingWorkspaceId?: Id<"workspaces">,
) {
  const startedAt = Date.now();
  await ctx.db.patch(threadId, {
    compactionStatus: "compacting",
    compactionUpdatedAt: startedAt,
  });
  await ctx.scheduler.runAfter(0, internal.compaction.runCompaction, {
    threadId,
    customerId,
    billingWorkspaceId,
    startedAt,
    ...(skipBalanceCharge ? { skipBalanceCharge } : {}),
  });
  await ctx.scheduler.runAfter(
    COMPACTION_STALE_MS,
    internal.compaction.recoverCompaction,
    { threadId, startedAt },
  );
}

/**
 * Whether the thread still waits for the run that began at `startedAt`. A
 * lock, a rollback or a newer run ends the wait. Runs scheduled before runs
 * carried their start only check that the thread is compacting.
 */
function isCurrentRun(thread: Doc<"threads">, startedAt: number | undefined) {
  return (
    thread.compactionStatus === "compacting" &&
    (startedAt === undefined || thread.compactionUpdatedAt === startedAt)
  );
}

/** Ends the compaction started at `startedAt` if it never finished. */
export const recoverCompaction = internalMutation({
  args: { threadId: v.id("threads"), startedAt: v.number() },
  handler: async (ctx, { threadId, startedAt }) => {
    const thread = await ctx.db.get(threadId);
    if (!thread || !isCurrentRun(thread, startedAt)) return null;
    await endCompaction(ctx, thread);
    console.warn("compaction_recovered", { threadId });
    return null;
  },
});

export const markCompacting = internalMutation({
  args: {
    threadId: v.id("threads"),
    customerId: v.string(),
    billingWorkspaceId: v.optional(v.id("workspaces")),
    skipBalanceCharge: v.optional(v.boolean()),
    unpaid: v.optional(v.boolean()),
  },
  handler: async (ctx, { threadId, customerId, billingWorkspaceId, skipBalanceCharge, unpaid }) => {
    const thread = await ctx.db.get(threadId);
    if (!thread) {
      throw new Error("Thread not found");
    }
    if (isCompacting(thread)) {
      return { started: false };
    }
    // Backstop for the checks in `compactThread` below — nothing may flip a
    // locked or incognito thread into compacting, whatever route it came in by.
    if (thread.lock) {
      throw new ConvexError("You cannot compact a locked chat.");
    }
    if (thread.incognito) {
      throw new ConvexError("You cannot compact an incognito chat.");
    }
    if (await freeJobsUsedUp(ctx, { userId: customerId, job: "summary" }, { unpaid })) {
      throw appError("COMPACT_LIMIT", "You can compact more chats tomorrow.");
    }
    if (billingWorkspaceId && !(await holdsBillingSeat(ctx, customerId, billingWorkspaceId))) {
      throw appError("WORKSPACE_BILLING_UNAVAILABLE", WORKSPACE_BILLING_UNAVAILABLE);
    }
    await beginCompaction(ctx, threadId, customerId, skipBalanceCharge, billingWorkspaceId);
    return { started: true };
  },
});

export const applyCompactionResult = internalMutation({
  args: {
    threadId: v.id("threads"),
    summary: v.string(),
    boundary: v.id("messages"),
    cost: v.number(),
    extraCost: v.optional(v.number()),
    startedAt: v.optional(v.number()),
  },
  handler: async (
    ctx,
    { threadId, summary, boundary, cost, extraCost, startedAt },
  ) => {
    const thread = await ctx.db.get(threadId);
    if (!thread) {
      throw new Error("Thread not found");
    }
    const now = Date.now();
    const nextCost = (thread.compactionCost ?? 0) + cost;
    const usageLog = [...(thread.compactionUsage ?? [])];
    if (cost > 0) {
      usageLog.push({
        cost,
        createdAt: now,
        ...(extraCost && extraCost > 0 ? { extraCost } : {}),
      });
    }
    const markers = [
      ...(thread.compactionMarkers ?? []),
      { messageId: boundary, createdAt: now },
    ];
    // Locked, rolled back or started over while the model was writing: the
    // summary retells messages this chat no longer shows. Only its cost is kept.
    const current = isCurrentRun(thread, startedAt);
    if (!current || !(await ctx.db.get(boundary))) {
      await ctx.db.patch(threadId, {
        compactionCost: nextCost,
        compactionUsage: usageLog,
      });
      if (current) await endCompaction(ctx, thread);
      return;
    }
    // The summary goes to its own row so the sidebar never reads it again.
    await writeCompactionSummary(ctx, thread, summary);
    await ctx.db.patch(threadId, {
      compactionBoundary: boundary,
      compactionStatus: "ready",
      compactionCost: nextCost,
      compactionUpdatedAt: now,
      compactionUsage: usageLog,
      compactionMarkers: markers,
    });
  },
});

export const clearCompactionStatus = internalMutation({
  args: {
    threadId: v.id("threads"),
    startedAt: v.optional(v.number()),
  },
  handler: async (ctx, { threadId, startedAt }) => {
    const thread = await ctx.db.get(threadId);
    if (thread && isCurrentRun(thread, startedAt)) {
      await endCompaction(ctx, thread);
    }
  },
});

function formatMessagesForSummary(
  messages: { role: "user" | "assistant"; content: string }[],
) {
  return messages
    .map((message) => {
      const label = message.role === "user" ? "User" : "Assistant";
      return `${label}: ${message.content}`;
    })
    .join("\n\n");
}

async function compactionPlan(secretKey: string | undefined, payer: string | undefined, shared: boolean) {
  if (!secretKey) return "unbilled";
  const paidOnly = readCapabilityGates().compaction;
  if (!shared && !paidOnly) return "unbilled";
  if (!payer) return "workspace_required";
  const autumn = new Autumn({ secretKey });
  if (!shared) {
    return await isPaidCustomer({ autumn, customerId: payer }) ? "unbilled" : "plan_required";
  }
  const customer = await readReplyBalanceCustomer(autumn, payer);
  if (!customer) return "unavailable";
  return snapshotIsPaid(customer) ? "paid" : paidOnly ? "plan_required" : "free";
}

export const runCompaction = internalAction({
  args: {
    threadId: v.id("threads"),
    customerId: v.string(),
    // Missing on runs scheduled before runs carried it.
    startedAt: v.optional(v.number()),
    skipBalanceCharge: v.optional(v.boolean()),
    billingWorkspaceId: v.optional(v.id("workspaces")),
  },
  handler: async (ctx, { threadId, customerId, startedAt, skipBalanceCharge, billingWorkspaceId }) => {
    // The thread owner's own key when they've added one (modelKeys/resolve.ts).
    const openRouterKey = await resolveOpenRouterKey(ctx, customerId);
    const autumnSecretKey = process.env.AUTUMN_SECRET_KEY;
    if (!openRouterKey.ok) {
      await ctx.runMutation(internal.compaction.clearCompactionStatus, {
        threadId,
        startedAt,
      });
      return;
    }
    const openRouterApiKey = openRouterKey.apiKey;
    const shared = !skipBalanceCharge && openRouterKey.source === "deployment";
    const billingTarget = billingWorkspaceId && workspaceBillingEnabled()
      ? workspaceBillingTarget(billingWorkspaceId)
      : null;
    const access = accessGateFor(ctx, customerId, { billingWorkspaceId });

    if (!(await access.allowed())) {
      await ctx.runMutation(internal.compaction.clearCompactionStatus, { threadId, startedAt });
      return;
    }

    const plan = await compactionPlan(autumnSecretKey, billingTarget?.customerId, shared);
    if (plan === "workspace_required" || plan === "plan_required" || plan === "unavailable") {
      await ctx.runMutation(internal.compaction.clearCompactionStatus, { threadId, startedAt });
      return;
    }

    let payload: {
      existingSummary?: string;
      messages: {
        role: "user" | "assistant";
        content: string;
        createdAt: number;
        fromSharedChat?: boolean;
      }[];
      boundaryMessageId: Id<"messages"> | null;
      current: boolean;
    };
    try {
      payload = await ctx.runQuery(internal.compaction.getCompactionPayload, {
        threadId,
        customerId,
        startedAt,
      });
    } catch {
      await ctx.runMutation(internal.compaction.clearCompactionStatus, {
        threadId,
        startedAt,
      });
      return;
    }

    // Nothing to summarize, or nobody waits for this run any more: don't pay
    // for its summary.
    const boundary = payload.boundaryMessageId;
    if (boundary === null || !payload.current) {
      await ctx.runMutation(internal.compaction.clearCompactionStatus, {
        threadId,
        startedAt,
      });
      return;
    }

    const conversationBlock = formatMessagesForSummary(quoteCopiedMessages(payload.messages));
    const promptParts = [
      payload.existingSummary
        ? `Prior summary:\n${payload.existingSummary}`
        : null,
      `Messages to incorporate:\n${conversationBlock}`,
    ].filter(Boolean);

    const modelMessages: ModelMessage[] = [
      {
        role: "user",
        content: promptParts.join("\n\n"),
      },
    ];

    // Scheduled after a turn; the seat may be gone by now. Checked right
    // before dispatch, and again on every request the SDK sends (retries).
    if (!(await access.allowed())) {
      await ctx.runMutation(internal.compaction.clearCompactionStatus, {
        threadId,
        startedAt,
      });
      return;
    }

    try {
      const allowed = plan === "paid" || await mayRunFreeJob(ctx, {
        userId: customerId,
        job: "summary",
        keySource: openRouterKey.source,
        billingCustomerId: plan === "free" ? null : billingTarget?.customerId ?? null,
      });
      if (!allowed) {
        await ctx.runMutation(internal.compaction.clearCompactionStatus, {
          threadId,
          startedAt,
        });
        return;
      }

      const openRouter = createOpenRouter({
        apiKey: openRouterApiKey,
        appName: APP_NAME,
        appUrl: siteUrl(),
        fetch: gatedFetch(access),
      });
      const model = openRouter.chat(COMPACTION_MODEL_ID);

      const result = await tracedGeneration(
        {
          userId: customerId,
          eventId: `${threadId}:compact:${boundary}`,
          convoId: threadId,
          eventName: "thread_compaction",
          properties: { model: COMPACTION_MODEL_ID },
        },
        () =>
          tracedGenerateText({
            model,
            system: COMPACTION_SYSTEM_PROMPT,
            messages: modelMessages,
            temperature: 0.2,
            timeout: COMPACTION_TIMEOUT_MS,
            providerOptions: {
              openrouter: {
                usage: { include: true },
              },
            },
          }),
      );

      const summary = result.text.trim();
      if (!summary) {
        throw new Error("Compaction returned an empty summary");
      }

      let cost = 0;
      const meta = (await result.providerMetadata) as
        | { openrouter?: { usage?: { cost?: number } } }
        | undefined;
      const reported = meta?.openrouter?.usage?.cost;
      if (typeof reported === "number" && reported > 0) {
        cost = reported;
      }

      let extraCost = 0;
      if (plan === "paid" && billingTarget && cost > 0) {
        // Compaction is AI token spend, so it bills plan-first via `ai_cost`
        // and overflows into the extra-usage bucket — same as inference. A retry
        // can lead to a second summary up to the same message, which is paid for
        // again, so the run's start is part of the key.
        extraCost = await chargeUsage(ctx, {
          ...billingTarget,
          idempotencyKey: `${threadId}:compact:${boundary}:${startedAt ?? 0}`,
          feature: AI_COST_FEATURE_ID,
          amount: cost,
          scaleUsage: true,
          source: "compaction",
        });
      }

      await ctx.runMutation(internal.compaction.applyCompactionResult, {
        threadId,
        summary,
        boundary,
        cost: !autumnSecretKey || plan === "paid" ? cost : 0,
        extraCost,
        startedAt,
      });
    } catch (error) {
      console.error("compaction_failed", {
        threadId,
        error: error instanceof Error ? error.message : String(error),
      });
      await ctx.runMutation(internal.compaction.clearCompactionStatus, {
        threadId,
        startedAt,
      });
    } finally {
      await flushBraintrust();
    }
  },
});

export const compactThread = action({
  args: {
    threadId: v.id("threads"),
  },
  handler: async (ctx, { threadId }): Promise<{ started: boolean }> => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) {
      throw new ConvexError("Not authenticated");
    }
    const userId = identity.subject;

    const thread = await ctx.runQuery(internal.compaction.getThreadForCustomer, {
      threadId,
      customerId: userId,
    });
    if (!thread) {
      throw new Error("Thread not found");
    }
    if (thread.compacting) {
      return { started: false };
    }
    // Compaction is a model reading the whole conversation and writing a prose
    // summary of it into our tables — the two things a locked thread rules out.
    if (thread.locked) {
      throw new ConvexError("You cannot compact a locked chat.");
    }
    if (thread.incognito) {
      throw new ConvexError("You cannot compact an incognito chat.");
    }

    const openRouterKey = await resolveOpenRouterKey(ctx, userId);
    const skipBalanceCharge = openRouterKey.ok && openRouterKey.source === "user";
    const autumnSecretKey = process.env.AUTUMN_SECRET_KEY;
    const billingTarget = autumnSecretKey ? await activeBillingTarget(ctx, userId) : null;
    const plan = await compactionPlan(autumnSecretKey, billingTarget?.customerId, !skipBalanceCharge);
    if (plan === "workspace_required") {
      throw appError("WORKSPACE_BILLING_UNAVAILABLE", WORKSPACE_BILLING_UNAVAILABLE);
    }
    if (plan === "plan_required") {
      throw appError("COMPACT_PLAN_REQUIRED", "Compaction is on paid plans.");
    }
    if (plan === "unavailable") {
      throw appError("COMPACT_UNAVAILABLE", "We couldn’t confirm your plan. Try compacting again shortly.");
    }
    if (plan === "paid" && autumnSecretKey && billingTarget) {
      const autumn = new Autumn({ secretKey: autumnSecretKey });
      // Allowed while either the plan pool or the extra-usage bucket has budget.
      const allowed = await hasUsageBalance({ autumn, customerId: billingTarget.customerId });
      if (!allowed) {
        throw appError("COMPACT_BALANCE", "Not enough usage to compact this thread.");
      }
    }

    return await ctx.runMutation(internal.compaction.markCompacting, {
      threadId,
      customerId: userId,
      billingWorkspaceId: billingTarget?.workspaceId,
      skipBalanceCharge,
      ...(plan === "free" ? { unpaid: true } : {}),
    });
  },
});

export const maybeScheduleCompaction = internalMutation({
  args: {
    threadId: v.id("threads"),
    customerId: v.string(),
    skipBalanceCharge: v.optional(v.boolean()),
    billingWorkspaceId: v.optional(v.id("workspaces")),
    unpaid: v.optional(v.boolean()),
  },
  handler: async (ctx, { threadId, customerId, skipBalanceCharge, billingWorkspaceId, unpaid }) => {
    const thread = await ctx.db.get(threadId);
    // The chat can be locked between its reply and this step.
    if (!thread || thread.lock || thread.incognito) {
      return { scheduled: false };
    }
    // The composer can't send while a chat is compacting, not even for a moment.
    if (await freeJobsUsedUp(ctx, { userId: customerId, job: "summary" }, { unpaid })) {
      return { scheduled: false };
    }
    if (isCompacting(thread)) {
      return { scheduled: false };
    }
    if (!(await isStillAllowed(ctx, customerId))) {
      return { scheduled: false };
    }
    if (billingWorkspaceId && !(await holdsBillingSeat(ctx, customerId, billingWorkspaceId))) {
      return { scheduled: false };
    }

    let boundaryCreatedAt = 0;
    if (thread.compactionBoundary) {
      const boundaryMessage = await ctx.db.get(thread.compactionBoundary);
      if (boundaryMessage) {
        boundaryCreatedAt = boundaryMessage.createdAt;
      }
    }

    const messages = await ctx.db
      .query("messages")
      .withIndex("by_thread_created_at", (q) =>
        q.eq("threadId", threadId).gt("createdAt", boundaryCreatedAt),
      )
      .collect();

    const estimatedTokens = estimateThreadTokens({
      summary: await readCompactionSummary(ctx, thread),
      messages,
    });

    if (estimatedTokens < COMPACTION_TOKEN_THRESHOLD) {
      return { scheduled: false };
    }

    await beginCompaction(ctx, threadId, customerId, skipBalanceCharge, billingWorkspaceId);
    return { scheduled: true };
  },
});
