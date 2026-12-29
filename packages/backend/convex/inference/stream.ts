import { stepCountIs, type ModelMessage, type Tool } from "ai";

import { components, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import type { ActionCtx } from "../_generated/server";
import { bestEffort } from "./bestEffort";
import {
  AccessEndedError,
  accessGateFor,
  createAccessGate,
  gatedFetch,
  isAccessDenial,
} from "../membership/accessGate";
import { ACCESS_ENDED_NOTICE } from "../membership/guard";
import { connectionCheck, onlyConnected } from "../connectors/stillConnected";
import { guardToolsWithAccess } from "./accessGuard";
import { createMutationQueue } from "./mutationQueue";
import { createToolStarts } from "./toolStarts";
import {
  buildReplyModel,
  replyModelAnalytics,
  type ModelRoute,
  type PlanModelBuilder,
} from "./modelRoute";
import { roomForChat } from "./chatHistory";
import { isOpenAttempt, isReplyEnded, type ReplyAttempt } from "./replyAttempt";
import { EMPTY_REPLY_FAILURE, repairFinalReply } from "./replyRepair";
import { createTurnUsageMeter } from "./turnUsage";
import { OutboundTimeoutError } from "../outbound/call";
import { chargeUsage } from "../usageLedger";
import { createReplyBilling } from "../billing/replyHolds";
import { WORKSPACE_BILLING_UNAVAILABLE, workspaceBillingEnabled, workspaceBillingTarget } from "../billing/workspace";
import { readCapabilityGates } from "./capabilityGates";
import { buildSystemPrompt } from "../prompts";
import { findRefusedSignIns, type RefusedApp } from "../connectedApps/signInCheck";
import { withAppRecordPrompt } from "../appRecords/prompt";
import {
  APPROVAL_WRAPUP_INSTRUCTION,
  applyAgentToolPolicy,
  withAgentPrompt,
  isAuditedBindingRead,
  isToolAllowedForAgent,
} from "../agentKit/policy";
import { createChatApprovalGate } from "./chatApprovalGate";
import {
  checkAutumnGate,
  createBillingClient,
  customModelMarkupFor,
  FREE_LOCKED_GATE,
  GATE_SENTINEL_PREFIX,
  type Gate,
  IMAGE_COST_MARKUP,
  IMAGE_GATE,
  isUnmeteredPlatinumTurn,
  MESSAGES_GATE,
  type ModelKey,
  MODEL_REQUIRED_FLAGS,
  OVERLOAD_SENTINEL,
  readFreeMessageUsage,
  readPlanState,
  readReplyBalanceCustomer,
  REASONING_GATE,
  REPLY_BALANCE_UNAVAILABLE,
  resolveModelKey,
  resolveOverloadCap,
  SEARCH_FEATURE_ID,
  SEARCH_GATE,
  snapshotFreeMessageUsage,
  snapshotGateAllowed,
  snapshotPlanState,
  TOOL_MAX_STEPS,
  UNBILLED_PLAN_STATE,
  UPLOAD_GATE,
} from "./billing";
import { flushBraintrust } from "../braintrust";
import { turnTelemetry } from "./turnTelemetry";
import { captureBackendPerformance } from "../performance";
import { planProblemOf, resolvePlanTurn } from "../aiPlans/chat";
import { planSentinel } from "../aiPlans/problems";
import { moveIfRanOut, replyKeyFor, startsReply } from "../aiPlans/runOutTurn";
import { resolveDirectRoute } from "../modelKeys/direct";
import { plainRefusalMessage } from "../modelKeys/plainRefusals";
import { rejectedKeyProblem } from "../modelKeys/rejection";
import { heldKeyOf, keyFetch } from "../modelKeys/running";
import { modelKeySentinel } from "../modelKeys/resolve";
import { authorizeBoundSpend, sharedReplyBalance, workspaceKeyRefused } from "../workspaceModelKeys/reply";
import {
  chatTurnModel,
  freeCapSentinel,
  isFreeTierTurn,
  readFreeTierConfig,
} from "../freeTier/policy";
import { APP_NAME } from "../site";
import { streamFlushIntervalMs } from "../streamFlush";
import { INLINE_STORE_MAX_BYTES, storeThenRegister } from "../uploads/ownership";
import {
  createBatchCalculatorTool,
  createCalculatorTool,
  type CalcPhasePayload,
} from "./math";
import {
  createCodeDocumentTool,
  createDocumentTool,
  createEditDocumentTool,
  type DocumentFormat,
  extractCompleteField,
  extractStreamingField,
  type DocumentPhasePayload,
} from "./documents";
import {
  createEditHtmlTool,
  createFullHtmlTool,
  createInlineHtmlTool,
  type HtmlPhasePayload,
} from "./html";
import { createReactArtifactTool } from "./reactArtifact";
import type { ArtifactBinding, MessagePhase, StepEnd } from "../validators";
import { createGenerateImageTool } from "./generateImage";
import {
  ASK_QUESTION_TOOL_NAME,
  createAskUserQuestionTool,
  type QuestionPhasePayload,
} from "./askQuestion";
import {
  createChatHistorySearchTool,
  type ChatHistoryPhasePayload,
} from "./historySearch";
import { createChartTool, type ChartSpec } from "./chart";
import {
  createSuggestIntegrationsTool,
  type IntegrationSuggestionPhasePayload,
} from "./integrationSuggest";
import {
  buildImagePrompt,
  callOpenRouterImageGeneration,
  ImageReferenceError,
  resolveImageReferences,
} from "./image";
import {
  BINDING_ACCESS_ENDED_ERROR,
  bindingNotReadOnlyError,
  readDeclaredSource,
} from "./bindingRead";
import {
  createMcpGatewayTools,
  isMcpToolName,
  MCP_CALL_TOOL_NAME,
  MCP_LIST_TOOLS_NAME,
  type McpCallAuthorizer,
  type McpServerConfig,
} from "./mcp";
import { runApprovedCall, withApprovedResult } from "./approvedCall";
import { resolveMcpLifecycleMetadata } from "./mcpMetadata";
import { findMcpServer, resolveMcpServerConfigs, type SkippedMcpServer } from "./mcpResolve";
import { createExaAnswerTool } from "./search";
import { findBuiltinSkill, withBuiltinSkills } from "../builtinSkills";
import { createLoadSkillTool, LOAD_SKILL_NAME } from "./skills";
import { OWN_SKILLS_INTRO, ownSkillsNote, safeLine, withOwnSkillsNote } from "./ownSkillsNote";
import { createWebFetchTool } from "./webFetch";
import { createWeatherTool, type WeatherPhasePayload } from "./weather";
import { resolveWeatherUnits } from "./openMeteo";
import { createFesClient, fesConfigFromEnv } from "../fes/client";
import { FES_TOOLS, isFesToolName } from "../fes/schemas";
import { localServiceRoute } from "../fes/serviceSearch";
import { createFesTools } from "../fes/tools";
import { withToolDeadline, withToolDeadlines } from "./toolDeadline";
import { retryTransient } from "./transient";
import {
  endedCutShort,
  errorForLog,
  providerStreamError,
  ReplyCutShortError,
  turnErrorMessage,
  turnFailure,
} from "./turnErrors";
import { wholeText } from "./wholeText";
import { createLocatorTool } from "../fes/locator";
import { LOCATOR_TOOL_NAME } from "../fes/locatorTypes";
import { convexLocatorDeps } from "../fes/locatorStore";
import { productAskedFor } from "../storeSearch/askedFor";
import { chatStoreSearch } from "../storeSearch/tool";
import { createFesDataTurn } from "../fesData/turn";
import { STORE_SEARCH_TOOL_NAME } from "../storeSearch/types";
import {
  ASK_QUESTION_WRAPUP_INSTRUCTION,
  buildRepeatedCallsInstruction,
  decideToolStep,
  FINAL_RESPONSE_SYSTEM_INSTRUCTION,
} from "./toolPolicy";
import { createFoodSafetyFirst } from "./foodSafetyFirst";
import { createFireGuard, fireReply } from "./fireGuard";
import { frameIntegrationTools } from "./dataFrame";
import { createTurnWords, NOTHING_OF_ITS_OWN } from "./ownWords/turn";
import { createPlainDashes, withPlainDashes } from "./plainDashes";
import { StepOutputBuffer } from "./stepOutput";
import {
  fetchSupermemoryPromptContext,
  isSupermemoryConfigured,
  supermemoryContainerTagForUser,
  type SupermemoryPromptContext,
} from "../supermemory";
import { searchSupermemoryConversations } from "../supermemorySearch";
import type { ChatHistoryMatch } from "../historySearch";
import {
  buildAnalyticsInput,
  estimatePromptContentTokens,
  finalizeWords,
} from "./finalize";

// Replayed live 2026-08-09: a warm /v4/profile answers in ~1.4s and a cold
// isolate runs slower still, so anything tighter than this quietly starved
// every turn of its memory context (the old 1.2s cap meant the lookup lost
// the race essentially always). The lookup starts before the gate checks and
// runs concurrently with them, so the ceiling rarely costs first-token time.
const MEMORY_LOOKUP_TIMEOUT_MS = 5_000;
const HTML_ARTIFACT_TOOLS = ["createInlineHtml", "createHtmlPage", "createReactArtifact", "editHtml"];
const SERVER_LOAD_REFRESH_AFTER_MS = 60_000;
const SLOW_STREAM_LOG_THRESHOLD_MS = 2_000;
// Per-call bounds for directory and locator lookups (toolDeadline.ts). The FES
// client ends a whole lookup after 10 s, its second try included; a locator
// may queue up to 30 s behind its host gate before fetching.
const FES_TOOL_DEADLINE_MS = 30_000;
const LOCATOR_TOOL_DEADLINE_MS = 45_000;
// Longest silence allowed between stream parts, tool time included.
const MODEL_STALL_MS = 120_000;

// --- Server-driven stream plumbing -----------------------------------------
// The component's stream() helper needs a live HTTP Response to pump; these
// replicate its database half (the status state machine + batched chunk
// writes) for the scheduled-action path, where nobody holds a connection
// open.

// Claim the stream before generating. Flipping pending → streaming up front
// (rather than on the first token) closes the window where a stale legacy
// client's POST or a stray double-schedule could start a second generation.
async function claimAssistantStream(ctx: ActionCtx, streamId: string) {
  const status = await ctx.runQuery(
    components.persistentTextStreaming.lib.getStreamStatus,
    { streamId },
  );
  if (status !== "pending") return false;
  await ctx.runMutation(
    components.persistentTextStreaming.lib.setStreamStatus,
    { streamId, status: "streaming" },
  );
  return true;
}

/** How often the opening words of a step land, until its first sentence ends. */
const OPENING_WRITE_MS = 150;

function createChunkAppender(ctx: ActionCtx, streamId: string) {
  let pending = "";
  let opening = true;
  let lastWriteAt = 0;
  const write = (text: string, final: boolean) =>
    ctx.runMutation(components.persistentTextStreaming.lib.addChunk, {
      streamId,
      text: wholeText(text),
      final,
    });
  return {
    // Buffer deltas and land them as each sentence or line ends. Lines count
    // too because a list or a table can have no full stop in it, and readers
    // see nothing until it lands. The opening words don't wait for their
    // sentence, because until then there is nothing to read at all. Doing that
    // for a whole reply would cost too much: every write makes each open page
    // read all of it again. Half an emoji at the end waits for the rest.
    append: async (text: string) => {
      pending += text;
      const whole = pending.replace(/\p{Surrogate}$/u, "").length;
      const ended = /[.!?]/.test(text) ? whole : pending.lastIndexOf("\n") + 1;
      const early = opening && Date.now() - lastWriteAt >= OPENING_WRITE_MS;
      const end = early ? whole : ended;
      const chunk = pending.slice(0, end);
      if (!chunk.trim()) return;
      if (pending.slice(0, ended).trim()) opening = false;
      pending = pending.slice(end);
      lastWriteAt = Date.now();
      await write(chunk, false);
    },
    // The text after a tool card has opening words of its own.
    startStep: () => {
      opening = true;
      lastWriteAt = 0;
    },
    // Flush the tail and mark the stream done.
    finish: async () => {
      const chunk = pending;
      pending = "";
      await write(chunk, true);
    },
    // Best-effort: the message row's own error status is the source of truth;
    // the stream just shouldn't claim to still be running.
    fail: async () => {
      try {
        await ctx.runMutation(
          components.persistentTextStreaming.lib.setStreamStatus,
          { streamId, status: "error" },
        );
      } catch {
        // Losing this write changes nothing user-visible.
      }
    },
  };
}

function createStreamTimings() {
  const startedAt = Date.now();
  const marks: Record<string, number> = {};
  const meta: {
    assistantId?: Id<"messages">;
    model?: string;
    streamId?: string;
  } = {};
  let logged = false;
  return {
    setMeta(patch: Partial<typeof meta>) {
      Object.assign(meta, patch);
    },
    mark(label: string) {
      marks[label] = Date.now() - startedAt;
    },
    snapshot() {
      return {
        total_ms: Date.now() - startedAt,
        ...Object.fromEntries(
          Object.entries(marks).map(([label, value]) => [
            `${label}_ms`,
            value,
          ]),
        ),
      };
    },
    log(reason: string, force = false) {
      if (logged) return;
      const elapsedMs = Date.now() - startedAt;
      if (!force && elapsedMs < SLOW_STREAM_LOG_THRESHOLD_MS) return;
      logged = true;
      console.warn("assistant_stream_timing", {
        reason,
        ...meta,
        elapsedMs,
        ...marks,
      });
    },
  };
}

async function rejectGatedRequest({
  ctx,
  attempt,
  gate,
}: {
  ctx: ActionCtx;
  attempt: ReplyAttempt;
  gate: Gate;
}) {
  await ctx.runMutation(internal.inference.setAssistantStatus, {
    ...attempt,
    status: "error",
    content: `${GATE_SENTINEL_PREFIX}${gate.sentinel}`,
  });
}

// Whether the picked model makes pictures: the Image tier, or a catalog model
// that does. Only a catalog slug has a "/".
async function makesPictures(ctx: ActionCtx, wireModel: string): Promise<boolean> {
  if (!wireModel.includes("/")) return wireModel === "Image";
  const { custom } = await retryTransient(() =>
    ctx.runQuery(internal.models.streamModelConfigInternal, { modelKey: resolveModelKey(wireModel), wireModel }),
  );
  return custom?.capabilities.imageOutput === true;
}

// Reject a free user's send because the server-overload cap has been hit. Writes
// the overload sentinel as the assistant message so the client shows the vague
// "servers under extra load" notice instead of a hard error. Mirrors
// rejectGatedRequest but is its own state — this is a transient throttle, not a
// plan gate, so it never routes to the upgrade flow.
async function rejectOverloadedRequest({
  ctx,
  attempt,
}: {
  ctx: ActionCtx;
  attempt: ReplyAttempt;
}) {
  await ctx.runMutation(internal.inference.setAssistantStatus, {
    ...attempt,
    status: "error",
    content: OVERLOAD_SENTINEL,
  });
}

// Run one assistant turn to completion, writing chunks into the streaming
// component as it goes. Scheduled with runAfter(0) by the mutation that
// minted the stream — the turn's life belongs to the deployment, not to
// whichever tab sent the message (W-134). `userId`/`userName` were captured
// by that (authenticated) mutation; a scheduled action has no ctx.auth.
export async function runAssistantTurn(
  ctx: ActionCtx,
  {
    streamId,
    userId,
    userName,
  }: { streamId: string; userId: string; userName?: string },
  givenPlan?: {
    route: Extract<ModelRoute, { kind: "plan" }>;
    buildPlanModel?: PlanModelBuilder;
  },
) {
  const timings = createStreamTimings();
  timings.setMeta({ streamId });
  timings.mark("bodyRead");

  // The turn may start well after the mutation that scheduled it. Re-check
  // access first: a member removed since then gets a short notice and no
  // model or tool call (membership/turnAccess.ts).
  const allowed = await retryTransient(() =>
    ctx.runMutation(internal.membership.turnAccess.endTurnIfAccessLost, {
      streamId,
      userId,
    }),
  );
  if (!allowed) {
    console.warn("assistant_turn_access_ended", { streamId });
    return;
  }
  // One access gate for the rest of the turn. Every outgoing model request
  // (each step, each SDK retry, the empty-reply repair) asks it through
  // gatedFetch, and so do tool calls, MCP dispatch and the image paint. The
  // first denial is final and ends the turn (onTurnAccessEnded, wired to
  // the abort controller once the stream writer starts).
  let onTurnAccessEnded: () => void = () => {};
  // Set when a company-key dispatch is refused because the original workspace
  // no longer authorizes this person. The per-step gate otherwise only checks
  // FES AI entitlement, including the captured billing workspace.
  let workspaceStop: string | null = null;

  // Retried on Convex's 1 s timeout: losing this read used to end the turn
  // before anything could mark the reply as failed (QA prompt 27).
  const requestInfo = await retryTransient(() =>
    ctx.runQuery(internal.inference.getRequestForStream, {
      streamId,
      userId,
      userName,
    }),
  );
  let access = accessGateFor(ctx, userId, {
    onDenied: () => onTurnAccessEnded(),
    billingWorkspaceId: requestInfo.billingWorkspaceId,
  });
  timings.setMeta({
    assistantId: requestInfo.assistantId,
    model: requestInfo.model,
  });
  // Stopped before the turn got going: there is nothing to ask the model.
  if (!isOpenAttempt(requestInfo, streamId)) return;
  const attempt: ReplyAttempt = { assistantId: requestInfo.assistantId, streamId };
  // Smoke or fire gets our own words and no model (inference/fireGuard.ts),
  // ahead of the key, plan and limit checks below. A model that makes pictures
  // may have been asked for one of a fire. That turn waits until its model is
  // known, since a free message goes to the chat model whatever was picked.
  const emergency = fireReply(requestInfo.said.at(-1) ?? "");
  const answerEmergency = async (content: string) => {
    console.warn("assistant_turn_fire_reply", { streamId });
    await retryTransient(() =>
      ctx.runMutation(internal.inference.setAssistantStatus, { ...attempt, status: "complete", content }),
    );
  };
  if (emergency && !(await makesPictures(ctx, requestInfo.model))) {
    return await answerEmergency(emergency);
  }
  const runMutation = createMutationQueue(ctx);
  timings.mark("requestInfo");
  const {
    captureAiGeneration,
    captureServerEvent,
    openBraintrustSpan,
    streamText,
  } = turnTelemetry(requestInfo.incognito);
  // Keeps an incognito chat's words out of the server log too.
  const privacy = { isPrivate: requestInfo.incognito };

  const customerId = userId;
  timings.mark("identity");

  const requestedModelKey = resolveModelKey(requestInfo.model);
  const exaApiKey = process.env.EXA_API_KEY || undefined;
  // A model on the user's own AI plan runs on that plan (aiPlans/chat.ts). One
  // from a provider they have their own key with runs on that key
  // (modelKeys/direct.ts). Everything else goes to OpenRouter on the user's
  // own key, else the company's, else the deployment's
  // (workspaceModelKeys/reply.ts). A failed own key does not move to the
  // company key. A failed company key stops, and does not move to credits or
  // free. With none of those, the message becomes the add-a-key prompt.
  let route: ModelRoute;
  const picked = givenPlan
    ? null
    : await resolvePlanTurn(ctx, {
        userId,
        model: requestInfo.model,
        thinking: requestInfo.thinking,
      });
  if (picked && !picked.ok) {
    const { provider, problem } = picked;
    console.warn("assistant_turn_plan_problem", { streamId, provider, problem });
    await ctx.runMutation(internal.inference.setAssistantStatus, {
      ...attempt,
      status: "error",
      content: planSentinel(provider, problem),
    });
    return;
  }
  const plan = givenPlan ?? picked;
  const direct = plan
    ? null
    : await resolveDirectRoute(ctx, { userId, slug: requestInfo.model, ownKey: requestInfo.ownKey });
  if (plan) {
    route = plan.route;
  } else if (direct?.ok) {
    route = direct.route;
  } else if (direct) {
    const { problem, provider } = direct;
    console.warn("assistant_turn_needs_model_key", { streamId, problem, provider });
    await ctx.runMutation(internal.inference.setAssistantStatus, {
      ...attempt,
      status: "error",
      content: modelKeySentinel(problem, provider),
    });
    return;
  } else {
    const key = await replyKeyFor(ctx, userId, requestInfo);
    if (key.outcome === "stop") {
      console.warn("assistant_turn_needs_model_key", { streamId });
      await ctx.runMutation(internal.inference.setAssistantStatus, {
        ...attempt,
        status: "error",
        content: key.content,
      });
      return;
    }
    route = key.route;
  }
  const companyRoute = route.kind === "openrouter" && route.source === "workspace" ? route : null;
  if (companyRoute) {
    const entitlement = access;
    access = createAccessGate(
      async () => {
        if (!(await entitlement.allowed())) return false;
        const spend = await authorizeBoundSpend(ctx, {
          userId,
          workspaceId: companyRoute.workspaceId,
          keyId: companyRoute.keyId,
          keyCipher: companyRoute.keyCipher,
        });
        if (spend.ok) return true;
        workspaceStop = spend.content;
        return false;
      },
      { onDenied: () => onTurnAccessEnded() },
    );
  }
  const planProvider = route.kind === "plan" ? route.provider : undefined;
  const keyProvider = route.kind === "key" ? route.model.provider : undefined;
  // The provider bills the user itself, so no plan of ours covers the model and
  // no price comes back.
  const billedElsewhere = route.kind !== "openrouter";
  const sharedBalance = sharedReplyBalance(route);
  // Their own key is handed over once, so each request asks whether it may
  // still be used.
  const ownKey = keyProvider ?? (route.kind === "openrouter" && route.source === "user" ? "openrouter" : null);
  const replyFetch = ownKey ? keyFetch(ctx, { userId, provider: ownKey }, gatedFetch(access)) : gatedFetch(access);
  const personalUsageSource = route.kind === "plan" ? "plan" : sharedBalance ? undefined : "key";
  // What a failed reply says: the add-a-key prompt when the provider refused the
  // user's own key partway (modelKeys/rejection.ts), else what went wrong.
  const failureReply = async (error: unknown) => {
    const held = heldKeyOf(error);
    if (held) return modelKeySentinel(held.problem, held.provider);
    if (route.kind === "plan") {
      const problem = planProblemOf(error);
      return problem ? planSentinel(route.provider, problem) : turnErrorMessage(error, privacy);
    }
    if (route.kind === "openrouter") {
      if (route.source === "workspace") {
        const refused = companyRoute
          ? await workspaceKeyRefused(ctx, { error, binding: companyRoute })
          : null;
        return refused ?? turnErrorMessage(error, privacy);
      }
      const problem = await rejectedKeyProblem(ctx, {
        error,
        userId,
        key: { apiKey: route.apiKey, source: route.source },
      });
      if (problem) return modelKeySentinel(problem);
      return turnErrorMessage(error, privacy);
    }
    const key = {
      apiKey: route.apiKey,
      source: "user" as const,
      provider: route.model.provider,
    };
    const problem = await rejectedKeyProblem(ctx, { error, userId, key });
    if (problem) return modelKeySentinel(problem, keyProvider);
    const said = turnErrorMessage(error, privacy);
    return (keyProvider && plainRefusalMessage(error)) ?? said;
  };
  // Web search is optional: without an Exa key a search turn runs without
  // the web instead of failing over a toggle this deployment can't honor.
  // The composer hides the toggle in that case (convex/features.ts), so
  // this only catches a stale tab.
  const searchEnabled = requestInfo.search && exaApiKey !== undefined;
  // Billing is optional (see createBillingClient): without it every gate
  // below stays open and nothing is deducted. A company key is not the shared
  // balance, so readsCompanyPlan stays false and Autumn is not opened.
  const billing = createBillingClient();
  const billingTarget = workspaceBillingEnabled() && requestInfo.billingWorkspaceId
    ? workspaceBillingTarget(requestInfo.billingWorkspaceId)
    : null;
  if (billing && sharedBalance && !billingTarget) {
    await runMutation(internal.inference.setAssistantStatus, {
      ...attempt, status: "error", content: WORKSPACE_BILLING_UNAVAILABLE,
    });
    return;
  }
  if (billingTarget && !(await access.allowed())) {
    await runMutation(internal.membership.turnAccess.settleAccessEnded, { streamId, userId });
    return;
  }
  const readsCompanyPlan = sharedBalance || route.kind !== "openrouter" || route.source === "user";
  const autumn = billingTarget && readsCompanyPlan ? billing : null;
  const billingCustomerId = billingTarget?.customerId ?? userId;
  const paidOnly = readCapabilityGates();

  // These checks are independent and all block token spend, so start them
  // together instead of stacking Convex + Autumn round trips. The customer
  // snapshot is one Autumn read that answers isPaid AND every gate below
  // locally, replacing what used to be ~11 separate check() round trips.
  const [multiplierEvent, customer] = await Promise.all([
    ctx.runQuery(internal.admin.getActiveMultiplierInternal, {}),
    autumn && sharedBalance ? readReplyBalanceCustomer(autumn, billingCustomerId) : null,
  ]);
  if (customer === undefined) {
    await runMutation(internal.inference.setAssistantStatus, {
      ...attempt,
      status: "error",
      content: REPLY_BALANCE_UNAVAILABLE,
    });
    return;
  }
  // `isPlatinum` rides along: it costs nothing extra to read and decides two
  // things below — whether this turn bills at all, and whether a custom model
  // carries its usual premium.
  const { isPaid, isPlatinum } = !autumn
    ? UNBILLED_PLAN_STATE
    : customer
      ? snapshotPlanState(customer)
      : await readPlanState({ autumn, customerId: billingCustomerId });
  const artifactsEnabled = isPaid || !paidOnly.artifacts;
  if (!isPaid && (paidOnly.connectedApps || paidOnly.customServers)) {
    requestInfo.mcpServers = requestInfo.mcpServers.filter(({ capability }) => !paidOnly[capability]);
    if (paidOnly.connectedApps) requestInfo.signedOutServers = [];
  }
  // The free tier (freeTier/policy.ts): a turn on the shared OpenRouter key
  // from someone who isn't paying runs on the free model whatever the picker
  // says, never thinks, and counts against a daily cap claimed below.
  const freeTurn =
    route.kind === "openrouter" &&
    route.source === "deployment" &&
    isFreeTierTurn({
      keySource: route.source,
      billingOn: autumn !== null,
      isPaid,
    });
  const freeTier = freeTurn ? readFreeTierConfig() : null;
  if (freeTurn) requestInfo.thinking = false;
  // Otherwise the Free model is free-only: a paid customer who still has it
  // selected is quietly routed to their Fast tier. Everything downstream
  // (gates, billing, the actual OpenRouter call) uses the effective key.
  const { modelKey, wireModel } = chatTurnModel({
    freeTurn,
    freeModelKey: freeTier?.modelKey ?? "Fast",
    requestedModelKey,
    wireModel: requestInfo.model,
    isPaid,
  });
  // One read answers the console's Models-tab knobs: the catalog model a
  // wire slug names (custom models ride the wire as their OpenRouter slug
  // and book under the Auto key), the tier override
  // (reroutes a tier to another OpenRouter model — null means the hardcoded
  // MODEL_IDS default), and whether the tier is restricted to paid plans.
  // A slug that's since been deleted or disabled simply doesn't resolve, so
  // the request runs as plain Auto instead of failing. `modelSlug` is what
  // actually serves the request — analytics and finalize carry it so the
  // books never lie about which model ran.
  const modelConfig = await ctx.runQuery(
    internal.models.streamModelConfigInternal,
    { modelKey, wireModel },
  );
  if (emergency && modelKey !== "Image" && !modelConfig.custom?.capabilities.imageOutput) {
    return await answerEmergency(emergency);
  }
  const modelOverride = modelConfig.custom ?? modelConfig.override;
  // Platinum's Fast tier is on the house. The turn still reports its true cost
  // to analytics — we very much want to know what we spent — it just never
  // touches the customer's usage pool or their per-message usage cost.
  const unmeteredTurn = isUnmeteredPlatinumTurn({
    isPlatinum,
    modelKey,
    isCustomModel: modelConfig.custom !== null,
  });
  timings.mark("preflightChecks");

  // Active usage-multiplier event (admin-configured). `multiplier` is a
  // deduction factor applied to what this request costs the user's usage pool
  // (e.g. 0.5 => "2x usage"). Fetched once; defaults to 1 (no-op) when no event
  // is running. `applyToFreeMessages` extends the scaling to the free-tier
  // per-message deduction.
  const usageFactor = multiplierEvent?.multiplier ?? 1;
  const scaleFreeMessages = multiplierEvent?.applyToFreeMessages === true;

  // Supermemory can be switched off per user. When it's not
  // active we neither retrieve profile context nor store completed turns.
  // Incognito turns force it off regardless of the user's setting — an ephemeral
  // chat must never leak into long-term memory.
  // Memory is optional for the deployment too: without a Supermemory key it
  // simply stays off rather than failing the turn.
  const memoryActive =
    (isPaid || !paidOnly.memory) &&
    requestInfo.memoryEnabled &&
    !requestInfo.incognito &&
    isSupermemoryConfigured();
  const memoryContainerTag = supermemoryContainerTagForUser(customerId);

  // Kick off the memory lookup now — it's a slow external round trip (up to
  // MEMORY_LOOKUP_TIMEOUT_MS) that the prompt needs, but nothing before the
  // prompt build depends on it. Starting it here lets it run concurrently with
  // the gate checks, model setup and initial status write instead of blocking
  // the first token serially inside the stream writer. Awaited just before the
  // prompt is assembled; by then it's usually already resolved.
  const memoryContextPromise = memoryActive
    ? bestEffort(
        "Supermemory prompt lookup",
        fetchSupermemoryPromptContext({
          containerTag: memoryContainerTag,
          query: requestInfo.latestUserText,
          beforeRequest: () => access.allowed(),
        }),
        MEMORY_LOOKUP_TIMEOUT_MS,
      )
    : undefined;

  // Server-side backstop for the free-tier upload cap: free users can attach
  // files up to FREE_MAX_FILE_BYTES, and the UI blocks anything larger before
  // it's sent — but a hand-crafted request could still smuggle an oversized file
  // through. Reject before spending anything.
  const uploadsCapped = !isPaid && paidOnly.largeUploads;
  if (uploadsCapped && requestInfo.hasOversizedAttachment) {
    return rejectGatedRequest({
      ctx,
      attempt,
      gate: UPLOAD_GATE,
    });
  }
  // One from earlier in the chat doesn't end it (someone who left a paid plan
  // keeps their chats): the model reads a note in its place.
  const leaveOutBigFiles = uploadsCapped && requestInfo.hasOversizedHistory;
  // The model that runs isn't always the one picked, and may take less of the
  // chat (inference/chatHistory.ts).
  const room = roomForChat(modelKey, modelConfig);
  const takesLess = room !== undefined && room < (requestInfo.room ?? Infinity);
  if (leaveOutBigFiles || takesLess) {
    const { messages, compactionSummary } = await retryTransient(() =>
      ctx.runQuery(internal.inference.getRequestForStream, {
        streamId,
        userId,
        userName,
        freePlan: leaveOutBigFiles,
        room,
      }),
    );
    requestInfo.messages = messages;
    // The messages start where the summary ends, so the two go together.
    requestInfo.compactionSummary = compactionSummary;
  }

  // Image turns never think or search — the composer forces both toggles off,
  // and a hand-crafted request shouldn't trip those gates on a tier where the
  // flags are meaningless. A custom catalog model that paints (imageOutput)
  // rides the Image tier's pipeline and entitlement, not the chat loop — the
  // Images API is model-generic, so the custom slug serves the paint.
  const customIsImage = modelConfig.custom?.capabilities.imageOutput === true;
  const isImageTurn =
    route.kind === "openrouter" && (modelKey === "Image" || customIsImage);
  // Which tier's gates the request answers to: all paints use the Image tier.
  const gateKey: ModelKey = customIsImage ? "Image" : modelKey;
  const imageToolAllowed =
    !freeTurn &&
    !isImageTurn &&
    ((!paidOnly.images && route.kind === "openrouter" && route.source === "user") ||
      (customer
        ? snapshotGateAllowed(customer, IMAGE_GATE)
        : autumn
          ? await checkAutumnGate({ autumn, customerId: billingCustomerId, gate: IMAGE_GATE })
          : !billing));
  // The model's own gates: paid users keep the per-tier Autumn
  // differentiation; free users answer to the admin's restriction list — a
  // restricted tier rejects with its usual sentinel (falling back to the
  // any-paid gate when it has none, i.e. a restricted Free tier), and a
  // tier taken off the list waives the model gate entirely so free users
  // can use it, metered by their messages allowance as always.
  const restrictFreeModel = gateKey === "Image"
    ? paidOnly.images
    : paidOnly.largeModels && modelConfig.restricted;
  const modelGates: readonly Gate[] = isPaid
    ? MODEL_REQUIRED_FLAGS[gateKey]
    : restrictFreeModel
      ? MODEL_REQUIRED_FLAGS[gateKey].length > 0
        ? MODEL_REQUIRED_FLAGS[gateKey]
        : [FREE_LOCKED_GATE]
      : [];
  const imagePass =
    !isPaid && modelKey === "Image" && !customIsImage
      ? await ctx.runQuery(internal.slots.imageAccessInternal, { customerId })
      : false;
  const requiredGates: Gate[] = [
    ...(billedElsewhere || imagePass ? [] : modelGates),
    ...(paidOnly.thinking && !billedElsewhere && requestInfo.thinking && !isImageTurn ? [REASONING_GATE] : []),
    ...(paidOnly.search && searchEnabled && !isImageTurn ? [SEARCH_GATE] : []),
  ];

  const gateResults = autumn
    ? await Promise.all(
        requiredGates.map(async (gate) => ({
          gate,
          allowed: customer
            ? snapshotGateAllowed(customer, gate)
            : await checkAutumnGate({ autumn, customerId: billingCustomerId, gate }),
        })),
      )
    : [];
  timings.mark("autumnGates");
  const deniedGate = gateResults.find((result) => !result.allowed)?.gate;
  if (deniedGate) {
    return rejectGatedRequest({
      ctx,
      attempt,
      gate: deniedGate,
    });
  }

  // Server-overload throttle (free users only). Use the cached PostHog daily
  // spend so a slow analytics read doesn't delay the model; refresh the cache in
  // the background when stale. Once spend crosses a tier, the per-day message
  // cap tightens below the normal allowance.
  if (autumn && !isPaid && sharedBalance) {
    const freeLoad = await ctx.runQuery(
      internal.serverLoad.getFreeCostSnapshotInternal,
      {},
    );
    const shouldRefreshLoad =
      freeLoad.updatedAt === null ||
      Date.now() - freeLoad.updatedAt > SERVER_LOAD_REFRESH_AFTER_MS;
    if (shouldRefreshLoad) {
      await ctx.scheduler.runAfter(0, internal.serverLoad.refresh, {});
    }
    const overloadCap = resolveOverloadCap(freeLoad.freeCostUsd);
    if (overloadCap !== null) {
      // Reuse the snapshot fetched in preflight; only re-read on fallback.
      const { used } = customer
        ? snapshotFreeMessageUsage(customer)
        : await readFreeMessageUsage({ autumn, customerId: billingCustomerId });
      if (used >= overloadCap) {
        await captureServerEvent({
          event: "free_overload_throttled",
          distinctId: customerId,
          properties: {
            cap: overloadCap,
            used,
            thread_id: requestInfo.threadId,
          },
        });
        return rejectOverloadedRequest({
          ctx,
          attempt,
        });
      }
    }
  }
  timings.mark("freeThrottle");

  // Last gate before tokens: take one of today's free messages, or tell the
  // user to come back tomorrow (or bring their own key).
  if (freeTier) {
    const claim = await runMutation(
      internal.freeTier.usage.claimFreeMessage,
      {
        userId: customerId,
        streamId,
        now: Date.now(),
        dailyLimit: freeTier.dailyLimit,
        globalDailyLimit: freeTier.globalDailyLimit,
      },
    );
    if (!claim.ok && claim.reason === "access") {
      // The seat went between the turn's first check and this claim. The
      // claim counted nothing; settle the reply with the access notice
      // unconditionally (a re-read could see a quick re-seat and leave the
      // reply pending), and send no model request.
      access.deny();
      console.warn("assistant_turn_access_ended", { streamId });
      await retryTransient(() =>
        ctx.runMutation(internal.membership.turnAccess.settleAccessEnded, {
          streamId,
          userId,
        }),
      );
      return;
    }
    if (!claim.ok) {
      console.warn("free_tier_cap_reached", { streamId, reason: claim.reason });
      await captureServerEvent({
        event: "free_tier_cap_reached",
        distinctId: customerId,
        properties: { reason: claim.reason, thread_id: requestInfo.threadId },
      });
      await ctx.runMutation(internal.inference.setAssistantStatus, {
        ...attempt,
        status: "error",
        content: freeCapSentinel(claim.reason),
      });
      return;
    }
  }

  const replyModel = buildReplyModel({
    route,
    modelKey,
    modelOverride,
    thinking: requestInfo.thinking,
    fetch: replyFetch,
    buildPlanModel: plan?.buildPlanModel,
  });
  const modelSlug = replyModel.model.modelId;
  timings.mark("modelReady");

  const claimed = await claimAssistantStream(ctx, streamId);
  if (!claimed) {
    // Someone already drove (or killed) this stream — never generate twice.
    console.warn("assistant_turn_not_claimed", { streamId });
    return;
  }
  const chunks = createChunkAppender(ctx, streamId);
  const append = chunks.append;
  const replyBilling = createReplyBilling(ctx, billingCustomerId, {
    shared: sharedBalance,
    workspaceId: billingTarget?.workspaceId,
    allowed: () => access.allowed(),
    isPaid,
    unmetered: unmeteredTurn,
    messageUnits: isImageTurn || !scaleFreeMessages ? 1 : usageFactor,
    customer,
  });
  try {
    await (async () => {
      const balanceProblem = await replyBilling.reserve();
      if (balanceProblem) {
        if (balanceProblem.status === 403) {
          await runMutation(internal.membership.turnAccess.settleAccessEnded, { streamId, userId });
          return;
        }
        if (freeTier) {
          await runMutation(internal.freeTier.usage.returnForStream, { streamId });
        }
        if (balanceProblem.message === `${GATE_SENTINEL_PREFIX}${MESSAGES_GATE.sentinel}`) {
          await ctx.scheduler.runAfter(0, internal.funnel.reachMilestone, {
            userId: customerId,
            milestone: "free_limit",
            properties: { model: modelKey, thread_id: requestInfo.threadId },
            repeat: true,
          });
        }
        await runMutation(internal.inference.setAssistantStatus, {
          ...attempt,
          status: "error",
          content: balanceProblem.message,
        });
        return;
      }
      timings.mark("streamWriterStart");
      const started = await runMutation(internal.inference.setAssistantStatus, {
        ...attempt,
        status:
          requestInfo.thinking && !isImageTurn ? "thinking" : "streaming",
      });
      timings.mark("initialStatus");
      // Stopped or started over while the turn was getting ready, so the
      // model was never asked and the free message it took goes back.
      if (!started) {
        if (freeTier) {
          await bestEffort(
            "free message return",
            runMutation(internal.freeTier.usage.returnForStream, { streamId }),
          );
        }
        return;
      }

      let text = "";
      let firstTextDeltaSeen = false;
      // Once true, the reply stays on whatever it runs on.
      let replyStarted = false;
      const stepOutput = new StepOutputBuffer();
      const protectStepText =
        requestInfo.thinking || requestInfo.latestMessageHasRuntimeMentions;
      // The user can stop generation from the UI, which writes status
      // "stopped" to the assistant message. The HTTP action keeps running
      // independently, so we poll that status while streaming and abort the
      // model request when a stop is requested.
      const abortController = new AbortController();
      // Only once: after a request has used the signal, a second abort() ends
      // the whole action in Convex (docs/fes/cloud/connector-reliability.md).
      const cancelRequest = () => {
        if (!abortController.signal.aborted) abortController.abort();
      };
      let stopped = false;
      // Set when a tool-call access re-check fails: the turn ends like a
      // stop, but the reply says why (inference/accessGuard.ts).
      let accessEnded = false;
      let streamEnded = false;
      let terminalStatusWritten = false;
      let stopPollTimer: ReturnType<typeof setTimeout> | undefined;
      const STOP_CHECK_INTERVAL_MS = 400;
      onTurnAccessEnded = () => {
        console.warn("assistant_turn_access_ended", { streamId });
        accessEnded = true;
        stopped = true;
        cancelRequest();
      };
      if (access.denied) onTurnAccessEnded();

      // Stop has settled the reply already, with the text that was on screen.
      // Only the notice for ended access is left for the turn to write.
      const persistStopped = async () => {
        await runMutation(internal.inference.clearPendingPhases, attempt);
        if (accessEnded) {
          await runMutation(internal.inference.setAssistantStatus, {
            ...attempt,
            status: "complete",
            content: [text.trimEnd(), workspaceStop ?? ACCESS_ENDED_NOTICE].filter(Boolean).join("\n\n"),
          });
        }
        terminalStatusWritten = true;
      };

      /** Whether the reply was stopped, started over or deleted. */
      const isReplyOver = async () => {
        try {
          return (await ctx.runQuery(internal.inference.getAssistantStatus, attempt)) === "stopped";
        } catch {
          return false;
        }
      };

      let plainDashes = createPlainDashes();
      // What FES AI told the model stays out of the reply (ownWords/guard.ts).
      const ownWords = createTurnWords();
      // One of each for the whole turn: a sentence can start before a tool
      // call and end after it (inference/fireGuard.ts).
      const replyGuard = createFireGuard(requestInfo.said);
      const thoughtGuard = createFireGuard(requestInfo.said, { silent: true });
      // A warm cooler leads with food safety (inference/foodSafetyFirst.ts).
      const foodSafety = createFoodSafetyFirst(requestInfo.said);
      const writeText = async (visible: string) => {
        if (!visible) return;
        if (text.length === 0) {
          await runMutation(internal.inference.setAssistantStatus, {
            ...attempt,
            status: "streaming",
          });
        }
        text += visible;
        await append(visible);
      };
      const showText = (visible: string) => writeText(foodSafety.push(visible));
      /** Writes what waited for the whole reply, once no more is coming. */
      const showHeldText = () => writeText(foodSafety.end());
      /** Shows what the guards still hold, when no more text comes for now. */
      const showWaitingText = () =>
        showText(replyGuard.push(plainDashes(ownWords.reply.end())) + replyGuard.end());
      const appendVisibleText = async (delta: string) => {
        if (!delta) return;
        if (!firstTextDeltaSeen) {
          firstTextDeltaSeen = true;
          timings.mark("firstTextDelta");
        }
        await endReasoning();
        await showText(replyGuard.push(plainDashes(ownWords.reply.push(delta))));
      };

      // Reasoning is streamed as its own block (before/between text). We open a
      // pending "thought" phase when reasoning starts, accumulate the raw text,
      // and finalize it with a duration + the captured reasoning when it ends.
      let reasoningActive = false;
      let reasoningText = "";
      let reasoningStart = 0;
      const startReasoning = async () => {
        if (reasoningActive) return;
        reasoningActive = true;
        reasoningText = "";
        reasoningStart = Date.now();
        await runMutation(internal.inference.addAssistantPhase, {
          ...attempt,
          phase: {
            kind: "thought",
            durationMs: 0,
            contentOffset: text.length,
            pending: true,
          },
        });
      };
      const endReasoning = async () => {
        if (!reasoningActive) return;
        reasoningActive = false;
        reasoningText += thoughtGuard.push(ownWords.thought.end()) + thoughtGuard.end();
        await runMutation(internal.inference.finalizeLastPendingThought, {
          ...attempt,
          durationMs: Date.now() - reasoningStart,
          text: reasoningText,
        });
      };

      // Shared by both calculator tools: write the finished calculation onto
      // the message's calc phase (filling the pending one when it exists).
      const persistCalc = async (calc: CalcPhasePayload) => {
        const { callIdx: _callIdx, ...fields } = calc;
        await runMutation(internal.inference.finalizeLastPendingCalc, {
          ...attempt,
          contentOffset: text.length,
          ...fields,
        });
      };

      // Poll for a user-requested stop OUT of the token loop. The old approach
      // awaited a Convex query inline before each stream part (throttled to
      // STOP_CHECK_INTERVAL_MS), which stalled the token flow ~every 400ms — a
      // handful of blocking round trips stitched through every response. Instead
      // run the status read on a background timer that just flips `stopped`; the
      // hot loop checks that flag synchronously, so tokens are never held up.
      //
      // The same timer doubles as the turn's liveness beacon: every ~25s it
      // stamps `heartbeatAt` on the assistant row, which is how the watchdog
      // cron (streamWatchdog.ts) knows this handler is still alive. If this
      // action dies without a terminal write, the beats stop and the watchdog
      // settles the message instead of leaving it shimmering forever.
      const HEARTBEAT_INTERVAL_MS = 25_000;
      let lastHeartbeatAt = Date.now();
      // A long text-only stream sends no new request to check at, so the
      // poll also re-reads access now and then and aborts on a denial.
      const ACCESS_POLL_INTERVAL_MS = 5_000;
      let lastAccessPollAt = Date.now();
      const scheduleStopPoll = () => {
        stopPollTimer = setTimeout(() => {
          void (async () => {
            if (streamEnded || stopped) return;
            let status: string | null = null;
            try {
              status = await ctx.runQuery(
                internal.inference.getAssistantStatus,
                attempt,
              );
            } catch {
              // Transient read error — leave `stopped` alone and keep polling.
            }
            if (streamEnded || stopped) return;
            if (status === "stopped") {
              stopped = true;
              cancelRequest();
              return;
            }
            if (Date.now() - lastAccessPollAt >= ACCESS_POLL_INTERVAL_MS) {
              lastAccessPollAt = Date.now();
              void access.allowed();
            }
            if (Date.now() - lastHeartbeatAt >= HEARTBEAT_INTERVAL_MS) {
              lastHeartbeatAt = Date.now();
              // Straight to runMutation, NOT the serialized mutation queue —
              // liveness must keep beating even if the queue is wedged.
              void ctx
                .runMutation(internal.inference.recordAssistantHeartbeat, attempt)
                .catch(() => {});
            }
            scheduleStopPoll();
          })();
        }, STOP_CHECK_INTERVAL_MS);
      };
      const stopStopPoll = () => {
        streamEnded = true;
        if (stopPollTimer !== undefined) {
          clearTimeout(stopPollTimer);
          stopPollTimer = undefined;
        }
      };

      // Shared by the weather tool. When visible, write the finished snapshot
      // onto the message's weather phase (filling the pending one) so the widget
      // renders. When the chat already has this place's widget, drop the pending
      // phase instead, so there is no second one.
      const persistWeather = async (
        weather: WeatherPhasePayload,
        visible: boolean,
      ) => {
        const { current, units, ...rest } = weather;
        if (visible) {
          await runMutation(internal.inference.finalizeLastPendingWeather, {
            ...attempt,
            contentOffset: text.length,
            place: rest.place,
            approximate: rest.approximate,
            latitude: rest.latitude,
            longitude: rest.longitude,
            timezone: rest.timezone,
            tempUnit: units.temp,
            windUnit: units.wind,
            temp: current.temp,
            apparentTemp: current.apparentTemp,
            humidity: current.humidity,
            windSpeed: current.windSpeed,
            code: current.code,
            isDay: current.isDay,
            ...(current.precipitation !== undefined
              ? { precipitation: current.precipitation }
              : {}),
            hourly: rest.hourly,
            daily: rest.daily,
          });
        } else {
          await runMutation(internal.inference.dropLastPendingWeather, attempt);
        }
        await captureServerEvent({
          event: "weather_fetched",
          distinctId: customerId,
          properties: {
            place: rest.place,
            approximate: rest.approximate,
            visible,
            thread_id: requestInfo.threadId,
          },
        });
      };

      // FES Directory tools (convex/fes). Always on when the deployment has
      // FES_DIRECTORY_MCP_URL; each result fills its pending phase so the
      // listing / company / coverage / brand / compare card renders.
      const fesConfig = fesConfigFromEnv();
      const useFirstPartyRouting = !requestInfo.agent && !requestInfo.approvedCall &&
        !requestInfo.latestMessageHasRuntimeMentions &&
        !requestInfo.mcpServers.some((server) => server.mentioned) &&
        !requestInfo.installedSkills.some((skill) => skill.mentioned);
      const serviceRoute = fesConfig && useFirstPartyRouting ? localServiceRoute(requestInfo.said) : null;
      const localService = serviceRoute === "safety-first" ? null : serviceRoute;
      const fesTools = fesConfig
        ? withToolDeadlines(createFesTools({
            client: createFesClient(fesConfig),
            localService,
            onPhase: async (write) => {
              // A reply that has ended clears its own pending cards. A lookup
              // that was cut short with it is not the directory's failure.
              if (stopped) return;
              if ("duplicateOf" in write || "skipped" in write) {
                await runMutation(internal.fes.phases.drop, {
                  ...attempt,
                  toolCallId: write.toolCallId,
                });
                return;
              }
              await runMutation(internal.fes.phases.finalize, {
                ...attempt,
                toolCallId: write.toolCallId,
                contentOffset: text.length,
                kind: write.kind,
                ...("result" in write
                  ? { fes: write.result }
                  : { error: write.error }),
              });
            },
          }), FES_TOOL_DEADLINE_MS)
        : {};

      // Manufacturer locators (convex/fes/locator.ts). Always on: public
      // locator pages only, per-source switches in fes/locatorConfig.ts, a
      // 24 h cache and a per-host request gate in Convex tables.
      const locatorTool = withToolDeadline(createLocatorTool({
        deps: convexLocatorDeps(ctx),
        onPhase: async (write) => {
          if ("duplicateOf" in write || "skipped" in write) {
            await runMutation(internal.fes.phases.drop, {
              ...attempt,
              toolCallId: write.toolCallId,
            });
            return;
          }
          await runMutation(internal.fes.phases.finalize, {
            ...attempt,
            toolCallId: write.toolCallId,
            contentOffset: text.length,
            kind: write.kind,
            ...("result" in write
              ? { fes: write.result }
              : { error: write.error }),
          });
        },
      }), { ms: LOCATOR_TOOL_DEADLINE_MS });

      // FES Data (convex/fesData): empty while its switch is off.
      const fesData = await createFesDataTurn({
        isAgent: Boolean(requestInfo.agent),
        attempt,
        runMutation,
        said: requestInfo.said,
        contentOffset: () => text.length,
        isStopped: () => stopped,
      });

      // Store search (convex/storeSearch): never in an incognito chat, and
      // storeSearch/claim.ts decides which words may leave.
      const storeSearchTool = chatStoreSearch({
        incognito: requestInfo.incognito,
        attempt,
        userId: customerId,
        runMutation,
        contentOffset: () => text.length,
        note: fesData.storeSearchNote,
      });

      // Write a validated chart spec onto the message's chart phase, filling
      // the pending one opened on tool-input-start so the card draws. Specs
      // the tool rejected never reach here — the model gets the reason back
      // and the stray pending phase is swept at turn end.
      const persistChart = async (chart: ChartSpec) => {
        await runMutation(internal.inference.finalizeLastPendingChart, {
          ...attempt,
          contentOffset: text.length,
          chart,
        });
        await captureServerEvent({
          event: "chart_rendered",
          distinctId: customerId,
          properties: {
            chart_type: chart.type,
            series: chart.series.length,
            stacked: chart.stacked === true,
            thread_id: requestInfo.threadId,
          },
        });
      };

      // Finalize an MCP tool call onto the message's pending `mcp` phase and
      // record an analytics event (mirrors the web_fetch capture).
      const persistMcp = async (info: {
        server: string;
        tool: string;
        ok: boolean;
        error?: string;
        answeredError?: boolean;
        ended?: StepEnd;
        reconnectServerId?: string;
      }) => {
        const lifecycle = resolveMcpLifecycleMetadata(
          requestInfo.mcpServers,
          info.server,
          info.tool,
        );
        await runMutation(internal.inference.finalizeLastPendingMcp, {
          ...attempt,
          contentOffset: text.length,
          server: info.server,
          tool: info.tool,
          ...lifecycle,
          ok: info.ok,
          ...(info.error ? { error: info.error } : {}),
          ...(info.answeredError ? { answeredError: true } : {}),
          ...(info.ended ? { ended: info.ended } : {}),
          ...(info.reconnectServerId
            ? { reconnectServerId: info.reconnectServerId as Id<"mcpServers"> }
            : {}),
        });
        await captureServerEvent({
          event: "mcp_tool_called",
          distinctId: customerId,
          properties: {
            server: info.server,
            tool: info.tool,
            ok: info.ok,
            thread_id: requestInfo.threadId,
          },
        });
      };

      // Finalize a load_skill call onto the message's pending `skill` phase
      // and record an analytics event (mirrors the MCP capture).
      const persistSkill = async (info: {
        name: string;
        ok: boolean;
        error?: string;
      }) => {
        await runMutation(internal.inference.finalizeLastPendingSkill, {
          ...attempt,
          contentOffset: text.length,
          name: info.name,
          ok: info.ok,
          ...(info.error ? { error: info.error } : {}),
        });
        await captureServerEvent({
          event: "skill_loaded",
          distinctId: customerId,
          properties: {
            skill: info.name,
            ok: info.ok,
            thread_id: requestInfo.threadId,
          },
        });
      };

      // Settle a suggestIntegrations call: the pick becomes an install card on
      // the message's pending `integrationSuggestion` phase; an empty result
      // drops the phase instead (nothing to card). The search half of the flow
      // settles the same way but stays out of the analytics — it isn't a store
      // miss, it's the model still choosing, and counting it would bury the
      // misses that actually tell us what the store is short of.
      const persistIntegrationSuggestion = async (
        payload: IntegrationSuggestionPhasePayload,
      ) => {
        if (payload.items.length > 0) {
          await runMutation(
            internal.inference.finalizeLastPendingIntegrationSuggestion,
            {
              ...attempt,
              query: payload.query,
              items: payload.items.map((item) => ({
                integrationId: item.integrationId as Id<"integrations">,
                name: item.name,
              })),
              contentOffset: text.length,
            },
          );
        } else {
          await runMutation(
            internal.inference.dropLastPendingIntegrationSuggestion,
            attempt,
          );
        }
        if (payload.stage === "searched") return;
        await captureServerEvent({
          event: "integrations_suggested",
          distinctId: customerId,
          properties: {
            query: payload.query,
            shown: payload.items.length,
            integrations: payload.items.map((item) => item.name),
            thread_id: requestInfo.threadId,
          },
        });
      };

      // Settle an askUserQuestion call: the questions land on the message's
      // pending `question` phase (an empty list drops it instead), and the
      // flag lets the turn end form-first without tripping the empty-reply
      // repair pass below.
      let askedUserQuestion = false;
      const persistAskQuestion = async (payload: QuestionPhasePayload) => {
        if (payload.questions.length > 0) {
          askedUserQuestion = true;
        }
        await runMutation(internal.inference.finalizeLastPendingQuestion, {
          ...attempt,
          questions: payload.questions,
          contentOffset: text.length,
        });
        await captureServerEvent({
          event: "question_form_shown",
          distinctId: customerId,
          properties: {
            questions: payload.questions.length,
            types: payload.questions.map((question) => question.type),
            thread_id: requestInfo.threadId,
          },
        });
      };

      // Settle a searchChatHistory call onto the message's pending `history`
      // phase and record an analytics event. The zero-match case still
      // finalizes (the chip says the archives came up empty) — the misses tell
      // us whether keyword search is cutting it or vector search is warranted.
      const persistHistorySearch = async (
        payload: ChatHistoryPhasePayload,
      ) => {
        await runMutation(internal.inference.finalizeLastPendingHistory, {
          ...attempt,
          query: payload.query,
          matches: payload.matches,
          contentOffset: text.length,
        });
        await captureServerEvent({
          event: "chat_history_searched",
          distinctId: customerId,
          properties: {
            query: payload.query,
            matches: payload.matches,
            thread_id: requestInfo.threadId,
          },
        });
      };

      // Kick off a background paint for a generateImage call: one mutation
      // stamps the prompt onto the pending `image` phase and schedules the
      // worker atomically, then the tool returns immediately — the paint can
      // take minutes without holding this stream open (which is what used to
      // time image generations out). Billing, finalizing, and analytics all
      // live in the worker (see imageWorker.ts).
      const startImagePaint = async ({
        prompt,
        callIdx,
      }: {
        prompt: string;
        callIdx: number;
      }) => {
        await runMutation(internal.inference.beginImageGeneration, {
          assistantId: requestInfo.assistantId,
          threadId: requestInfo.threadId,
          userId: customerId,
          prompt,
          callIdx,
          contentOffset: text.length,
          streamId: requestInfo.streamId,
          billingKey: `${requestInfo.assistantId}:${requestInfo.streamId}:image:${callIdx}`,
          skipBalanceCharge: !sharedBalance,
        });
        await captureServerEvent({
          event: "image_paint_started",
          distinctId: customerId,
          properties: {
            thread_id: requestInfo.threadId,
            via: "tool",
            call_idx: callIdx,
          },
        });
      };

      // --- Live document streaming -------------------------------------------
      // createDocument's body arrives as the tool call's JSON input. We open the
      // documents row on tool-input-start (so the card + panel latch on), then
      // patch the partial title/content into it as the input streams — throttled,
      // since the model emits many tiny deltas. `finalizeDocumentCall` writes the
      // complete body and flips the row to "complete" once the input is whole.
      type DocStream = {
        documentId: Id<"documents"> | null;
        ready: Promise<Id<"documents"> | null>;
        format: DocumentFormat;
        raw: string;
        title: string;
        content: string;
        fileName: string;
        language: string;
        lastFlush: number;
      };
      const docStreams = new Map<string, DocStream>();
      const finishedDocCreates = new Map<string, Id<"documents">>();

      /** A code file is kept as written. In the rest no em dash is ever shown.
       *  What FES AI told the model is in neither (ownWords/written.ts). */
      const shownDoc = ({ format, title, content, fileName, language }: DocStream, isOver = false) => ({
        title: withPlainDashes(ownWords.written.label(title, isOver)),
        ...(format === "code"
          ? { fileName: ownWords.written.label(fileName, isOver), language: ownWords.written.label(language, isOver) }
          : {}),
        content:
          format === "code"
            ? ownWords.written.code(content, isOver)
            : withPlainDashes(ownWords.written.document(content, isOver)),
      });

      const flushDocStream = async (s: DocStream) => {
        if (!s.documentId) return; // row not inserted yet; finalize writes it
        s.lastFlush = Date.now();
        await runMutation(internal.documents.patchStreamingContent, {
          documentId: s.documentId,
          ...shownDoc(s),
        });
      };

      // Open the streaming row + pending `document` phase for a createDocument
      // call keyed by its tool-call id. Called the moment whirl starts the call
      // (tool-input-start) so the card's progress bar shows while it writes;
      // also called on tool-call for providers that never stream the input, so
      // those don't skip the progress bar entirely. Idempotent per id.
      const ensureDocStream = (
        toolCallId: string,
        format: DocumentFormat,
        contentOffset = text.length,
      ): DocStream | null => {
        if (finishedDocCreates.has(toolCallId)) return null;
        const existing = docStreams.get(toolCallId);
        if (existing) return existing;
        const entry: DocStream = {
          documentId: null,
          ready: Promise.resolve(null),
          format,
          raw: "",
          title: "",
          content: "",
          fileName: "",
          language: "",
          lastFlush: 0,
        };
        // Register BEFORE awaiting the insert, so execute() finalization for a
        // very fast tool call sees the in-flight row and waits instead of
        // creating a fallback document.
        docStreams.set(toolCallId, entry);
        entry.ready = (async () => {
          const { documentId } = await runMutation(
            internal.documents.openStreamingDocument,
            {
              threadId: requestInfo.threadId,
              userId: customerId,
              ...attempt,
              format,
              contentOffset,
            },
          );
          entry.documentId = documentId;
          return documentId;
        })();
        return entry;
      };

      const openDocStream = async (
        toolCallId: string,
        format: DocumentFormat,
      ): Promise<void> => {
        const entry = ensureDocStream(toolCallId, format);
        if (!entry) return;
        await entry.ready;
        if (entry.title || entry.content) {
          await flushDocStream(entry);
        }
      };

      const completeDocToolCall = (
        toolCallId: string,
        documentId: Id<"documents">,
      ) => {
        docStreams.delete(toolCallId);
        finishedDocCreates.set(toolCallId, documentId);
      };

      // Finalize a document tool call onto the message's pending `document`
      // phase and record an analytics event. Create and edit share this; `op`
      // distinguishes them on the card and in the event.
      const persistDocument = async (payload: DocumentPhasePayload) => {
        await runMutation(internal.inference.finalizeLastPendingDocument, {
          ...attempt,
          contentOffset: text.length,
          op: payload.op,
          documentId: payload.documentId,
          ...(payload.title !== undefined ? { title: payload.title } : {}),
          ...(payload.editCount !== undefined
            ? { editCount: payload.editCount }
            : {}),
          ...(payload.ok !== undefined ? { ok: payload.ok } : {}),
          ...(payload.error !== undefined ? { error: payload.error } : {}),
        });
        await captureServerEvent({
          event:
            payload.op === "create"
              ? "document_created"
              : "document_edited_by_whirl",
          distinctId: customerId,
          properties: {
            document_id: payload.documentId,
            thread_id: requestInfo.threadId,
            ...(payload.editCount !== undefined
              ? { edit_count: payload.editCount }
              : {}),
            ...(payload.ok !== undefined ? { ok: payload.ok } : {}),
          },
        });
      };

      // Close out a createDocument call: write the final body and flip the row
      // to "complete", reusing the row the stream loop opened. Falls back to
      // creating one here for the rare provider that delivers the whole tool
      // input in one shot (no tool-input-start/delta ever seen).
      const finalizeDocumentCall = async ({
        toolCallId,
        title,
        content,
        format,
        fileName,
        language,
      }: {
        toolCallId: string;
        title: string;
        content: string;
        format: DocumentFormat;
        fileName?: string;
        language?: string;
      }) => {
        const alreadyFinished = finishedDocCreates.get(toolCallId);
        if (alreadyFinished) return { documentId: alreadyFinished };

        const streamed = ensureDocStream(toolCallId, format);
        if (streamed) {
          const documentId = await streamed.ready;
          if (documentId) {
            await runMutation(internal.documents.finalizeDocument, {
              documentId,
              title,
              content,
              format,
              ...(fileName !== undefined ? { fileName } : {}),
              ...(language !== undefined ? { language } : {}),
            });
            completeDocToolCall(toolCallId, documentId);
            return { documentId };
          }
        }
        const { documentId } = await runMutation(
          internal.documents.openStreamingDocument,
          {
            threadId: requestInfo.threadId,
            userId: customerId,
            ...attempt,
            format,
            contentOffset: text.length,
          },
        );
        await runMutation(internal.documents.finalizeDocument, {
          documentId,
          title,
          content,
          format,
          ...(fileName !== undefined ? { fileName } : {}),
          ...(language !== undefined ? { language } : {}),
        });
        completeDocToolCall(toolCallId, documentId);
        return { documentId };
      };

      // Settle a createDocument stream whose tool call never completed — the
      // turn was stopped, the provider errored, or the call itself died (a
      // truncated or malformed JSON input is the classic way a large document
      // "never works"). The content already streamed into the row, so salvage
      // it: flip the row to "complete" with whatever arrived and settle the
      // pending chat phase so the card survives instead of vanishing. A stream
      // that never received a byte drops its pending card instead — there's
      // nothing to show.
      const settleOpenDocStream = async (toolCallId: string) => {
        const openStream = docStreams.get(toolCallId);
        if (!openStream) return;
        docStreams.delete(toolCallId);
        // A row the insert refused (access ended) has nothing to settle.
        const documentId = await openStream.ready.catch(() => null);
        if (!documentId) return;
        const { title, content, fileName, language } = shownDoc(openStream, true);
        await runMutation(internal.documents.finalizeDocument, {
          documentId,
          title: title || "Untitled",
          content,
          format: openStream.format,
          ...(openStream.format === "code"
            ? {
                fileName: fileName || "untitled.txt",
                language: language || "text",
              }
            : {}),
        });
        finishedDocCreates.set(toolCallId, documentId);
        if (content.trim()) {
          await runMutation(internal.inference.finalizeLastPendingDocument, {
            ...attempt,
            contentOffset: text.length,
            op: "create",
            documentId,
            title: title || "Untitled",
            ok: true,
          });
        } else {
          await runMutation(internal.inference.dropPendingDocumentPhase, {
            ...attempt,
            op: "create",
          });
        }
      };

      // If a turn is stopped or errors while createDocument bodies are still
      // streaming, their rows would be stuck "streaming" forever. Settle every
      // open stream so the panel lands on an editable doc. Idempotent.
      const finalizeOpenDocStreams = async () => {
        for (const id of [...docStreams.keys()]) {
          await settleOpenDocStream(id);
        }
      };

      // --- HTML streaming ----------------------------------------------------
      // createInlineHtml and createHtmlPage both work just like createDocument:
      // the body arrives as the tool call's JSON input. Open the row on
      // tool-input-start so the card (and, for full pages, the auto-opened side
      // panel) latches on, patch the partial html as it streams (throttled),
      // and finalize when the input is whole.
      // createReactArtifact rides this same machinery: same table, same row
      // lifecycle, same cards. Only two things differ — the runtime stamped on
      // the row, and which input field carries the body ("html" vs "code").
      type HtmlStream = {
        // Null until the row insert resolves. The entry is registered
        // synchronously (before the insert is awaited), so an execute() that
        // fires during that window finds it and reuses the row via `ready`
        // instead of taking the fallback path and creating a SECOND (orphaned,
        // forever-"streaming") row.
        htmlId: Id<"htmlArtifacts"> | null;
        ready: Promise<void>;
        mode: "inline" | "full";
        runtime: "html" | "react";
        bodyField: "html" | "code";
        raw: string;
        title: string;
        content: string;
        lastFlush: number;
      };
      const htmlStreams = new Map<string, HtmlStream>();
      // MCP gateway inputs, accumulated as they stream so the integration and
      // tool names can be stamped onto the pending phase the moment their
      // fields close. Discovery is a real phase too: if initialization fails,
      // the attempted integration still belongs in the activity history.
      const mcpPhaseStreams = new Map<
        string,
        {
          raw: string;
          described: boolean;
          gatewayTool: string;
        }
      >();
      const toolStarts = createToolStarts();
      // The phase each tool call opened, to take it off if the call is refused.
      const openedPhases = new Map<string, MessagePhase>();
      // HTML creates that are finalized, so nothing opens one again. Finalize
      // deletes the map entry, and reopening it would add a second pending
      // phase (a stray "working" card until turn end) and an orphaned row.
      // Mirrors the doc path's finishedDocCreates.
      const finishedHtmlCreates = new Set<string>();

      const flushHtmlStream = async (s: HtmlStream) => {
        if (!s.htmlId) return; // row not inserted yet; finalize writes the body
        s.lastFlush = Date.now();
        await runMutation(internal.html.patchHtmlContent, {
          htmlId: s.htmlId,
          content: ownWords.written.page(s.content, false),
          title: ownWords.written.label(s.title, false),
        });
      };

      const openHtmlStream = (
        toolCallId: string,
        mode: "inline" | "full",
        runtime: "html" | "react" = "html",
      ): Promise<void> => {
        if (finishedHtmlCreates.has(toolCallId)) {
          return Promise.resolve();
        }
        const existing = htmlStreams.get(toolCallId);
        if (existing) return existing.ready;
        const offset = text.length;
        const entry: HtmlStream = {
          htmlId: null,
          ready: Promise.resolve(),
          mode,
          runtime,
          bodyField: runtime === "react" ? "code" : "html",
          raw: "",
          title: "",
          content: "",
          lastFlush: 0,
        };
        // Register BEFORE awaiting the insert, so a concurrent finalize for this
        // tool call sees the in-flight row and waits on `ready` for it.
        htmlStreams.set(toolCallId, entry);
        entry.ready = (async () => {
          // Show the "Drawing a visualization" / "Building the page" card the
          // instant the tool starts — before the row insert round-trips — so
          // there's a clear in-progress state even when the tool input arrives
          // in one shot. The htmlId gets attached below once the row exists, so
          // the card can then latch onto the live row and stream.
          await runMutation(internal.inference.addAssistantPhase, {
            ...attempt,
            phase: {
              kind: "html",
              mode,
              op: "create",
              contentOffset: offset,
              pending: true,
            },
            idempotencyKey: `html:${toolCallId}`,
          });
          const { htmlId } = await runMutation(
            internal.html.createStreamingHtml,
            {
              threadId: requestInfo.threadId,
              userId: customerId,
              kind: mode,
              runtime,
              createdByMessageId: requestInfo.assistantId,
              streamId,
            },
          );
          entry.htmlId = htmlId;
          await runMutation(internal.inference.attachStreamingHtmlId, {
            ...attempt,
            htmlId,
            mode,
          });
        })();
        return entry.ready;
      };

      // Finalize any HTML tool call (inline create, full create, or edit) onto
      // the message's pending `html` phase and record an analytics event.
      const persistHtml = async (payload: HtmlPhasePayload) => {
        await runMutation(internal.inference.finalizeLastPendingHtml, {
          ...attempt,
          contentOffset: text.length,
          op: payload.op,
          mode: payload.mode,
          htmlId: payload.htmlId,
          ...(payload.title !== undefined ? { title: payload.title } : {}),
          ...(payload.editCount !== undefined
            ? { editCount: payload.editCount }
            : {}),
          ...(payload.ok !== undefined ? { ok: payload.ok } : {}),
          ...(payload.error !== undefined ? { error: payload.error } : {}),
        });
        await captureServerEvent({
          event:
            payload.op === "edit"
              ? "html_edited_by_whirl"
              : payload.mode === "full"
                ? "full_html_requested"
                : "inline_html_created",
          distinctId: customerId,
          properties: {
            html_id: payload.htmlId,
            mode: payload.mode,
            thread_id: requestInfo.threadId,
            ...(payload.editCount !== undefined
              ? { edit_count: payload.editCount }
              : {}),
          },
        });
      };

      // Close out a createInlineHtml/createHtmlPage call: write the final body
      // and flip the row to "complete", reusing the row the stream loop opened.
      // Falls back to creating one here for a provider that delivers the whole
      // input at once.
      const finalizeHtmlCall = async ({
        toolCallId,
        title,
        html,
        mode,
        runtime = "html",
        bindings,
      }: {
        toolCallId: string;
        title: string;
        html: string;
        mode: "inline" | "full";
        runtime?: "html" | "react";
        /** React artifacts only: the declared, already-validated data reads. */
        bindings?: ArtifactBinding[];
      }) => {
        // Mark finished up front so a stream part processed mid-finalize can
        // never reopen this call's stream.
        finishedHtmlCreates.add(toolCallId);
        const streamed = htmlStreams.get(toolCallId);
        if (streamed) {
          await streamed.ready; // wait for the in-flight insert + pending phase
          htmlStreams.delete(toolCallId);
          if (streamed.htmlId) {
            await runMutation(internal.html.finalizeStreamingHtml, {
              htmlId: streamed.htmlId,
              title,
              content: html,
              kind: mode,
              ...(bindings ? { bindings } : {}),
            });
            // The row may have opened inline and only learned it was a panel
            // artifact from the completed input; align the card with it.
            if (runtime === "react" && streamed.mode !== mode) {
              streamed.mode = mode;
              if (mode === "full") {
                await runMutation(
                  internal.inference.promoteStreamingArtifactToFull,
                  {
                    ...attempt,
                    htmlId: streamed.htmlId,
                  },
                );
              }
            }
            return { htmlId: streamed.htmlId };
          }
        }
        const { htmlId } = await runMutation(internal.html.createStreamingHtml, {
          threadId: requestInfo.threadId,
          userId: customerId,
          kind: mode,
          runtime,
          createdByMessageId: requestInfo.assistantId,
          streamId,
        });
        await runMutation(internal.html.finalizeStreamingHtml, {
          htmlId,
          title,
          content: html,
          ...(bindings ? { bindings } : {}),
        });
        return { htmlId };
      };

      // Settle an html stream whose tool call never completed — a stop, a
      // provider error, or a broken tool-call input. Mirrors
      // settleOpenDocStream: salvage the streamed body into a "complete" row
      // and settle the pending chat phase, or drop the phase when nothing
      // usable arrived so the card doesn't linger.
      const settleOpenHtmlStream = async (toolCallId: string) => {
        const openStream = htmlStreams.get(toolCallId);
        if (!openStream) return;
        htmlStreams.delete(toolCallId);
        // A row the insert refused (access ended) has nothing to settle.
        await openStream.ready.catch(() => undefined);
        if (!openStream.htmlId) return;
        finishedHtmlCreates.add(toolCallId);

        /* Half an HTML document still renders something worth keeping, which
           is why the salvage path exists. Half a JSX module is a syntax error
           and nothing else — so an interrupted react artifact is failed
           outright and its card dropped, rather than salvaged into a card
           whose only content is a parse error. */
        if (openStream.runtime === "react") {
          await runMutation(internal.html.failStreamingHtml, {
            htmlId: openStream.htmlId,
            error: `${APP_NAME} stopped before this app was finished.`,
          });
          await runMutation(internal.inference.dropPendingHtmlPhase, {
            ...attempt,
            op: "create",
          });
          return;
        }

        const title = ownWords.written.label(openStream.title);
        const content = ownWords.written.page(openStream.content);
        await runMutation(internal.html.finalizeStreamingHtml, {
          htmlId: openStream.htmlId,
          title,
          content,
        });
        if (content.trim()) {
          await runMutation(internal.inference.finalizeLastPendingHtml, {
            ...attempt,
            contentOffset: text.length,
            op: "create",
            mode: openStream.mode,
            htmlId: openStream.htmlId,
            ...(title ? { title } : {}),
            ok: true,
          });
        } else {
          await runMutation(internal.inference.dropPendingHtmlPhase, {
            ...attempt,
            op: "create",
          });
        }
      };

      // If a turn is stopped or errors while html bodies are still streaming,
      // settle every open stream so the cards land instead of spinning forever.
      const finalizeOpenHtmlStreams = async () => {
        for (const id of [...htmlStreams.keys()]) {
          await settleOpenHtmlStream(id);
        }
      };

      const persistComplete = async () => {
        // A model can abandon a streamed artifact/tool call after opening it.
        // Settle every open row and pending phase before marking the message
        // complete so the UI never has a finished reply with live indicators.
        await finalizeOpenDocStreams();
        await finalizeOpenHtmlStreams();
        await runMutation(internal.inference.clearPendingPhases, attempt);
        await runMutation(internal.inference.setAssistantStatus, {
          ...attempt,
          status: "complete",
          content: text,
        });
        terminalStatusWritten = true;
      };

      // --- Image tier ---------------------------------------------------------
      // gpt-image-2 turns skip the whole chat pipeline — no tools, memory
      // lookup, MCP or prompt build. One Images API request; the bytes land in
      // storage, the attachment lands on the assistant row (which the client
      // watches reactively — that's what morphs the skeleton into the picture),
      // and billing rides the normal finalize path. Everything after this block
      // is chat-only.
      if (isImageTurn && route.kind === "openrouter") {
        scheduleStopPoll();
        const generationStartedAt = Date.now();
        const { userImages, lastGeneratedImage } = requestInfo.imageRequest;
        const prompt = buildImagePrompt({
          text: requestInfo.imageRequest.prompt,
          userImages,
          hasPreviousImage: lastGeneratedImage !== null,
        });
        // The user's own attachments ride first (keeping the @imgN numbering
        // the composer showed), then the previous generated image — the edit
        // target on follow-up turns — always last, matching the prompt labels.
        const referenceSources = [
          ...userImages,
          ...(lastGeneratedImage ? [lastGeneratedImage] : []),
        ];

        try {
          // Read every reference out of storage and inline it: the Images API
          // won't fetch a Convex storage link (see resolveImageReferences).
          const inputReferences = await resolveImageReferences({
            storage: ctx.storage,
            references: referenceSources,
            abortSignal: abortController.signal,
          });
          timings.mark("imageReferences");
          if (!(await access.allowed())) throw new AccessEndedError();
          const result = await callOpenRouterImageGeneration({
            apiKey: route.apiKey,
            prompt,
            inputReferences,
            abortSignal: abortController.signal,
            model: modelSlug,
          });
          stopStopPoll();
          const generationDurationMs = Date.now() - generationStartedAt;
          timings.mark("providerDone");
          const billedCost = typeof result.cost === "number" ? result.cost * IMAGE_COST_MARKUP : undefined;
          const chargeId = await replyBilling.bookModel({
            ...attempt,
            cost: billedCost ?? 0,
            usageFactor,
            worked: true,
          });
          // A user stop drops the paint here. Access that ended while a priced
          // response was already arriving falls through instead: keepImages
          // below is false, so nothing is stored, but the known cost bills.
          if (stopped && !accessEnded) {
            await persistStopped();
            timings.mark("stopped");
            const performanceSnapshot = timings.snapshot();
            await bestEffort(
              "stopped image performance analytics",
              captureBackendPerformance({
                operation: "image_generation",
                outcome: "stopped",
                durationMs: performanceSnapshot.total_ms,
                distinctId: customerId,
                properties: {
                  ...performanceSnapshot,
                  model: modelSlug,
                  tier: modelKey,
                },
              }),
            );
            timings.log("stopped", true);
            return;
          }

          // The paint is paid for and bills below either way; a member removed
          // while it ran gets no stored image and no attachment.
          const keepImages = await access.allowed();
          for (const [index, image] of keepImages ? result.images.entries() : []) {
            // Stored with its pending uploads row, so the orphan sweep covers
            // it if the reply vanishes before it lands; null when it already has.
            const storageId = await storeGeneratedImageFile(
              ctx,
              runMutation,
              userId,
              attempt,
              image.blob,
              image.mediaType,
            );
            if (!storageId) continue;
            const extension =
              image.mediaType.split("/")[1]?.split("+")[0] || "png";
            await runMutation(internal.inference.attachGeneratedImage, {
              ...attempt,
              attachment: {
                id: crypto.randomUUID(),
                name:
                  result.images.length > 1
                    ? `generated-image-${index + 1}.${extension}`
                    : `generated-image.${extension}`,
                size: image.blob.size,
                type: image.mediaType,
                storageId,
              },
            });
          }

          // keepImages false: the gate already marked the turn as ended,
          // so this writes the notice instead of a finished picture reply.
          if (keepImages) await persistComplete();
          else await persistStopped();
          timings.mark("persistComplete");

          await bestEffort(
            "assistant stats persistence",
            runMutation(internal.inference.setAssistantStats, {
              ...attempt,
              durationMs: generationDurationMs,
              personalUsageSource: billedCost === undefined && !keepImages ? undefined : personalUsageSource,
            }),
          );

          // Images bill at a marked-up rate: the user's pool is deducted a
          // multiple of what OpenRouter charged. The marked-up figure flows
          // through finalize untouched, so the deduction, the persisted
          // usageCost and the LLM analytics all agree on one number. The raw
          // provider cost is kept on the image_generated event below.
          if (billedCost === undefined) {
            // A paint we can't price is a paint we eat. Nothing downstream can
            // tell the difference, so this is the only place it can be seen.
            console.warn("image_turn_missing_cost", {
              assistantId: requestInfo.assistantId,
              customerId,
              model: modelSlug,
            });
          }
          await ctx.scheduler.runAfter(
            0,
            internal.replyJobs.finalizeAssistantTurn,
            {
              assistantId: requestInfo.assistantId,
              threadId: requestInfo.threadId,
              streamId: requestInfo.streamId,
              customerId,
              model: modelKey,
              modelSlug,
              isPaid,
              chargeReceipt: { chargeId },
              billingWorkspaceId: billingTarget?.workspaceId,
              skipBalanceCharge: !sharedBalance,
              // Paints always bill, Platinum included — the freebie is the
              // Fast tier, not the picture.
              unmetered: false,
              incognito: requestInfo.incognito,
              memoryActive,
              memoryContainerTag,
              usageFactor,
              scaleFreeMessages,
              thinking: false,
              search: false,
              latencyMs: generationDurationMs,
              cost: billedCost,
              ...finalizeWords({
                incognito: requestInfo.incognito,
                text: "",
                latestUserText: requestInfo.latestUserText,
                analyticsInput: [{ role: "user", content: prompt }],
              }),
              performance: timings.snapshot(),
            },
          );
          await bestEffort(
            "image generation analytics",
            captureServerEvent({
              event: "image_generated",
              distinctId: customerId,
              properties: {
                thread_id: requestInfo.threadId,
                edited: lastGeneratedImage !== null,
                reference_count: inputReferences.length,
                image_count: result.images.length,
                provider_cost: result.cost,
                duration_ms: generationDurationMs,
                image_model: result.model,
              },
            }),
          );
          timings.mark("scheduledFinalize");
          timings.log("imageComplete");
        } catch (error) {
          stopStopPoll();
          if (isAccessDenial(error)) access.deny();
          if (stopped || abortController.signal.aborted) {
            await persistStopped();
            timings.mark("stopped");
            const performanceSnapshot = timings.snapshot();
            await bestEffort(
              "stopped image performance analytics",
              captureBackendPerformance({
                operation: "image_generation",
                outcome: "stopped",
                durationMs: performanceSnapshot.total_ms,
                distinctId: customerId,
                properties: {
                  ...performanceSnapshot,
                  model: modelSlug,
                  tier: modelKey,
                },
              }),
            );
            timings.log("stopped", true);
            return;
          }
          await runMutation(internal.inference.clearPendingPhases, attempt);
          await runMutation(internal.streamWatchdog.failTurnForStream, {
            streamId,
            content:
              // A reference image that never made it out of storage isn't the
              // provider's fault — say what actually went wrong.
              error instanceof ImageReferenceError
                ? `Image generation failed: ${error.message}.`
                : error instanceof OutboundTimeoutError
                  ? "This image took too long, so I stopped waiting for it. Try again."
                  : await failureReply(error),
          });
          // Finalize never runs on the error path, so capture the failed
          // generation here — mirroring the chat pipeline's error capture.
          timings.mark("error");
          const performanceSnapshot = timings.snapshot();
          await Promise.all([
            captureAiGeneration({
              distinctId: customerId,
              traceId: requestInfo.assistantId,
              model: modelSlug,
              provider: "openrouter",
              baseUrl: "https://openrouter.ai/api/v1",
              spanName: "image",
              input: [{ role: "user", content: prompt }],
              outputChoices: [],
              latencySeconds: (Date.now() - generationStartedAt) / 1000,
              isError: true,
              properties: {
                thread_id: requestInfo.threadId,
                tier: modelKey,
                thinking: false,
                search: false,
              },
            }),
            captureBackendPerformance({
              operation: "image_generation",
              outcome: "error",
              durationMs: performanceSnapshot.total_ms,
              distinctId: customerId,
              properties: {
                ...performanceSnapshot,
                model: modelSlug,
                tier: modelKey,
              },
            }),
          ]);
          timings.log("error", true);
          throw turnFailure(error, privacy);
        }
        return;
      }

      // MCP: the model gets each available integration's name +
      // description in the prompt, plus two gateway tools — mcp_list_tools to
      // discover what an integration offers and mcp_call_tool to run one. No
      // per-turn tools/list round trips; header decryption and OAuth refresh
      // run lazily (memoized) the first time the model reaches for one, so a
      // turn that never touches an integration pays nothing for them.
      // The approval gate (agentKit/policy.ts via inference/chatApprovalGate.ts),
      // enforced in the MCP gateway rather than in the UI. With an agent,
      // calls not on the audited list are refused (read-only agent) or wait
      // for an approval card. A plain chat runs the same gate in ask-first
      // mode, so nothing unaudited auto-runs there either. An approval runs
      // only in the continuation turn it started.
      // Set once a card goes up so prepareStep can end the turn cleanly.
      let approvalRequested = false;
      const activeAgent = requestInfo.agent;
      // The model can call a tool this agent wasn't given: the prompt describes
      // most of them. The SDK refuses that call, so it opens nothing either.
      const withheld = (toolName: string) =>
        (!artifactsEnabled && HTML_ARTIFACT_TOOLS.includes(toolName)) ||
        (activeAgent !== null && !isToolAllowedForAgent(activeAgent, toolName));
      const approvalGate: McpCallAuthorizer = createChatApprovalGate({
        runMutation,
        userId: customerId,
        turn: requestInfo,
        contentOffset: () => text.length,
        onAccessDenied: () => access.deny(),
        onApprovalRequested: () => {
          approvalRequested = true;
        },
        onBlocked: (action, reason) =>
          persistMcp({
            server: action.integration,
            tool: action.tool,
            ok: false,
            error: reason,
          }),
      });

      let mcpTools: Record<string, Tool> = {};
      let partialListLine = (_reply: string) => "";
      let mcpIntegrations: { name: string; description?: string }[] = [];
      /* The gateway's memoized server resolver, hoisted so the chart tool can
         reach it too — a live chart validates its data source by actually
         reading it once, here, before the chart is ever shown. Null when the
         user has nothing connected. */
      let resolveMcpConfigs: (() => Promise<McpServerConfig[]>) | null = null;
      const mayUse = connectionCheck(ctx, access, userId);
      /**
       * Read one declared data source, right now, at authoring time.
       *
       * Both live surfaces use it and must keep using the same one: a live
       * chart validates its field mapping against the real response, and a
       * react artifact proves every binding before the page is finalized. If
       * they ever diverge, one of them starts shipping sources the other
       * would have caught.
       */
      const readIntegrationSource = async ({
        integration,
        tool: toolName,
        args,
      }: {
        integration: string;
        tool: string;
        args?: string;
      }) => {
        if (!resolveMcpConfigs) {
          return {
            ok: false as const,
            error: "The user has no integrations connected.",
          };
        }
        let parsedArgs: Record<string, unknown> = {};
        if (args?.trim()) {
          try {
            const raw: unknown = JSON.parse(args);
            if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
              throw new Error("not an object");
            }
            parsedArgs = raw as Record<string, unknown>;
          } catch {
            return {
              ok: false as const,
              error: "`args` isn't a JSON-encoded object.",
            };
          }
        }
        // Refused before anything is resolved: an unaudited binding (every
        // one, while BINDING_READ_ALLOWLIST is empty) never decrypts a grant,
        // refreshes an OAuth token or opens a session. The same check runs
        // again on the resolved server in readDeclaredSource.
        const stored = findMcpServer(requestInfo.mcpServers, integration);
        if (!stored) {
          return {
            ok: false as const,
            error: `"${integration}" isn't connected right now.`,
          };
        }
        if (!isAuditedBindingRead(stored.preset, toolName)) {
          return {
            ok: false as const,
            error: bindingNotReadOnlyError(stored.name, toolName),
          };
        }
        // The turn's gate and abort signal, like any gateway call.
        if (!(await access.allowed())) {
          return { ok: false as const, error: BINDING_ACCESS_ENDED_ERROR };
        }
        let servers: McpServerConfig[];
        try {
          servers = await resolveMcpConfigs();
        } catch (error) {
          if (isAccessDenial(error)) {
            return { ok: false as const, error: BINDING_ACCESS_ENDED_ERROR };
          }
          return {
            ok: false as const,
            error: "The user's integrations could not be reached right now.",
          };
        }
        return await readDeclaredSource({
          servers,
          integration,
          tool: toolName,
          args: parsedArgs,
          beforeRequest: () => mayUse(stored),
          signal: abortController.signal,
        });
      };
      // @mentioned integrations get their toolsets fetched ahead of the model
      // call and injected into the prompt, so the model can run their tools
      // without a discovery round trip. Kicked off here so it overlaps the
      // memory lookup; awaited just before the prompt is assembled.
      let mentionedToolsPromise:
        | Promise<{ server: string; toolLines: string[] }[]>
        | undefined;
      // Apps that end sign-ins for good are asked first (connectedApps/signInCheck.ts).
      let refusedSignIns: Promise<RefusedApp[]> | undefined;
      const { signedOutServers } = requestInfo;
      if (requestInfo.mcpServers.length + signedOutServers.length > 0) {
        mcpIntegrations = [
          ...requestInfo.mcpServers.map((server) => ({
            name: server.name,
            ...(server.description ? { description: server.description } : {}),
          })),
          ...signedOutServers.map(({ name }) => ({
            name,
            description:
              "Its sign-in has expired. Call it as usual, so the user gets a button to reconnect it.",
          })),
        ];

        // Uses the same connection validation as artifact data bindings
        // (convex/artifactData.ts). A server whose grant is missing or whose
        // refresh fails drops out rather than failing the turn. The gateway
        // tells the model about the ones left out here.
        const skippedServers: SkippedMcpServer[] = signedOutServers.map((server) => ({
          ...server,
          signIn: "expired",
        }));
        const resolveConfigs = async (): Promise<McpServerConfig[]> => {
          const connected = await onlyConnected(ctx, userId, requestInfo.mcpServers);
          for (const server of requestInfo.mcpServers) {
            if (connected.includes(server)) continue;
            skippedServers.push({ id: server.id, name: server.name, gone: true });
          }
          return await resolveMcpServerConfigs(connected, {
            // An OAuth refresh is a provider request like any other: it goes
            // through the turn's access gate and stops with the turn.
            fetch: gatedFetch(access),
            signal: abortController.signal,
            persistRefreshedTokens: (tokens) =>
              runMutation(internal.mcpOAuthFlow.updateOAuthTokens, {
                serverId: tokens.serverId as Id<"mcpServers">,
                accessTokenCipher: tokens.accessTokenCipher,
                refreshTokenCipher: tokens.refreshTokenCipher,
                expiresAt: tokens.expiresAt,
                expectedRefreshTokenCipher: tokens.expectedRefreshTokenCipher,
                expectedServerRevision: tokens.expectedServerRevision,
              }),
            // A grant that won't refresh used to just vanish from the turn:
            // the model was told the integration wasn't connected, the user
            // was told nothing at all, and settings still said "Ready to
            // use". Record it so the app can ask for the reconnect.
            onAuthExpired: async ({
              serverId,
              reason,
              expectedRefreshTokenCipher,
              expectedServerRevision,
            }) => {
              await runMutation(internal.mcpServers.markAuthExpired, {
                id: serverId as Id<"mcpServers">,
                reason,
                at: Date.now(),
                ...(expectedRefreshTokenCipher ? { expectedRefreshTokenCipher } : {}),
                ...(expectedServerRevision ? { expectedServerRevision } : {}),
              });
            },
            onSkipped: (server) => skippedServers.push(server),
          });
        };

        // Memoized so the OAuth refresh + header decryption run at most once
        // per turn, shared by every gateway call.
        let configsPromise: Promise<McpServerConfig[]> | undefined;
        resolveMcpConfigs = () => (configsPromise ??= resolveConfigs());
        const gateway = createMcpGatewayTools({
          resolveServers: resolveMcpConfigs,
          skippedServers,
          authorize: approvalGate,
          openedRecord: requestInfo.appRecord,
          // Including the @mention preload, which runs outside any tool call.
          beforeDispatch: mayUse,
          // A stop or ended access aborts requests already in flight.
          signal: abortController.signal,
          onToolsListed: async ({ server, toolCount }) => {
            await captureServerEvent({
              event: "mcp_tools_listed",
              distinctId: customerId,
              properties: {
                server,
                tool_count: toolCount,
                thread_id: requestInfo.threadId,
              },
            });
          },
          onToolsListResult: (result) => persistMcp({ ...result, tool: MCP_LIST_TOOLS_NAME }),
          onToolResult: persistMcp,
          onModelRead: ownWords.hearCall,
          onServerResult: async ({ id, revision, ok, error, authExpired, toolRan }) => {
            if (!id) return;
            await runMutation(
              internal.mcpServers.recordConnectionResult,
              {
                id: id as Id<"mcpServers">,
                ok,
                ...(error ? { error } : {}),
                ...(authExpired ? { authExpired } : {}),
                ...(toolRan ? { toolRan } : {}),
                at: Date.now(),
                expectedServerRevision: revision,
              },
            );
          },
        });
        mcpTools = gateway.tools;
        partialListLine = gateway.partialListLine;

        // The reply an approval started goes on: its card says what happened.
        if (!requestInfo.approvalContinuation) {
          refusedSignIns = findRefusedSignIns(requestInfo.mcpServers, gateway.refusesSignIn);
        }

        const mentioned = requestInfo.mcpServers.filter(
          (server) => server.mentioned,
        );
        if (mentioned.length > 0) {
          mentionedToolsPromise = Promise.all(
            mentioned.map((server) => gateway.preloadTools(server.name)),
          ).then((results) =>
            results.filter(
              (r): r is NonNullable<typeof r> => r !== null,
            ),
          );
        }
      }

      // Skills: name + description in the prompt, one load_skill gateway
      // tool to pull a skill's text on demand. FES AI's built-in FM
      // playbooks (convex/builtinSkills) are listed for everyone, free or
      // paid; store and custom installs follow the skills switch.
      // @mentioned installs arrive with their instructions inlined: those go
      // straight into the prompt, and the tool treats them as already loaded.
      const userSkills = isPaid || !paidOnly.skills ? requestInfo.installedSkills : [];
      const installedSkills: { name: string; description?: string }[] =
        withBuiltinSkills(
          userSkills.map(({ name, description }) => ({ name, description: description && safeLine(description) })),
        );
      const mentionedSkills: { name: string; instructions: string }[] =
        userSkills.flatMap((skill) =>
          skill.mentioned &&
          skill.instructions &&
          !findBuiltinSkill(skill.name)
            ? [{ name: skill.name, instructions: skill.instructions }]
            : [],
        );
      foodSafety.watch(userSkills, mentionedSkills);
      const skillTools: Record<string, Tool> = {
        [LOAD_SKILL_NAME]: createLoadSkillTool({
          skills: installedSkills,
          preloaded: mentionedSkills.map((skill) => skill.name),
          fetchSkill: async (name) =>
            findBuiltinSkill(name) ??
            (await ctx.runQuery(internal.skillStore.loadSkillText, {
              userId: customerId,
              name,
            })),
          onLoaded: async (info) => {
            foodSafety.loaded(info);
            await persistSkill(info);
          },
        }),
      };

      // Incognito chats are sent no reminder.
      const skillsNote = requestInfo.incognito ? null : ownSkillsNote(userSkills, requestInfo.said);

      let memoryContext: SupermemoryPromptContext | undefined;
      if (memoryActive) {
        // Started before the stream writer so it overlapped the gate checks and
        // setup above; by now it's usually already resolved (see
        // memoryContextPromise), so this await rarely costs first-token time.
        memoryContext =
          (await memoryContextPromise) ?? {
            staticFacts: [],
            dynamicFacts: [],
            memories: [],
          };
      }
      timings.mark("memoryLookup");

      // Tool listings for @mentioned integrations, fetched concurrently with
      // the memory lookup above. An unreachable server resolves to nothing —
      // the turn proceeds and the model falls back to lazy discovery.
      const mcpMentionedIntegrations = mentionedToolsPromise
        ? await mentionedToolsPromise
        : undefined;
      for (const { server, toolLines } of mcpMentionedIntegrations ?? []) {
        ownWords.hear(frameIntegrationTools(server, toolLines.join("\n")));
      }

      const refused = (await refusedSignIns) ?? [];
      timings.mark("signInCheck");
      if (
        refused.length > 0 &&
        (await runMutation(internal.connectedApps.holdReply.holdForSignIn, {
          assistantId: attempt.assistantId,
          streamId,
          apps: refused.map((app) => ({ ...app, serverId: app.serverId as Id<"mcpServers"> })),
        }))
      ) {
        // The model was never asked, so the free message goes back.
        if (freeTier) {
          await bestEffort(
            "free message return",
            runMutation(internal.freeTier.usage.returnForStream, { streamId }),
          );
        }
        return;
      }

      // Incognito turns are anonymous: the model gets none of the user's saved
      // personalization — no name, preferences, locale, timezone or location,
      // on top of memory already being forced off above. Anything tied to the
      // account stays out of the prompt and the weather tool's defaults. Thread-
      // local artifacts authored during the incognito chat itself still flow
      // through, since they belong to this ephemeral conversation, not the user.
      const anon = requestInfo.incognito;
      const ctxUserName = anon ? undefined : requestInfo.userName;
      const ctxPreferences = anon ? undefined : requestInfo.userPreferences;
      const ctxTimeZone = anon ? undefined : requestInfo.timeZone;
      const ctxLocale = anon ? undefined : requestInfo.locale;
      const ctxLatitude = anon ? undefined : requestInfo.latitude;
      const ctxLongitude = anon ? undefined : requestInfo.longitude;
      const ctxPlace = anon ? undefined : requestInfo.place;
      const ctxUnitsSystem = anon ? undefined : requestInfo.unitsSystem;

      // A chat running as an agent appends the agent's instructions after
      // the base prompt (agentKit/policy.ts), leaving prompts.ts alone.
      const baseSystemPrompt = buildSystemPrompt({
        search: searchEnabled,
        webEnabled: exaApiKey !== undefined,
        compactionSummary: requestInfo.compactionSummary,
        userPreferences: ctxPreferences,
        userName: ctxUserName,
        timeZone: ctxTimeZone,
        locale: ctxLocale,
        hasLocation:
          ctxLatitude !== undefined || Boolean(ctxTimeZone),
        memoryContext,
        integrationsOff: requestInfo.integrationsOff,
        mcpIntegrations:
          mcpIntegrations.length > 0 ? mcpIntegrations : undefined,
        mcpMentionedIntegrations:
          mcpMentionedIntegrations && mcpMentionedIntegrations.length > 0
            ? mcpMentionedIntegrations
            : undefined,
        askedIntegrations:
          mcpIntegrations.length > 0
            ? requestInfo.mcpServers.filter((server) => server.askedNow).map(({ name }) => name)
            : undefined,
        skills: installedSkills.length > 0 ? installedSkills : undefined,
        mentionedSkills:
          mentionedSkills.length > 0 ? mentionedSkills : undefined,
        threadDocuments: requestInfo.threadDocuments,
        htmlEnabled: artifactsEnabled,
        imageToolEnabled: imageToolAllowed,
        threadHtmlArtifacts: requestInfo.threadHtmlArtifacts,
        now: Date.now(),
      });
      const turnSystemPrompt = withAgentPrompt(
        localService
          ? `${baseSystemPrompt}\n\nZIP ${localService.zip} is already known for this service request. Do not ask for a ZIP, city, or location confirmation, even as an optional follow-up, unless a tool reports a conflict with another location the user gave. When there are service cards, finish with what to ask the Service Company when calling.`
          : baseSystemPrompt,
        requestInfo.agent,
      );
      const systemPrompt = withAppRecordPrompt(turnSystemPrompt, requestInfo.appRecord) + fesData.instructions;
      const product = activeAgent ? null : productAskedFor(requestInfo.imageRequest.prompt);
      const canForceFirstTool =
        route.kind === "openrouter" && useFirstPartyRouting &&
        !requestInfo.thinking && modelSlug === "openai/gpt-5.4-nano";
      const storesFirst =
        product && !fesData.leavesToOffers(requestInfo.imageRequest.prompt) && storeSearchTool[STORE_SEARCH_TOOL_NAME];
      const firstTool = localService ? "find_by_brand" : storesFirst ? STORE_SEARCH_TOOL_NAME : null;
      // Providers report the prompt side as one lump that also carries the
      // system prompt and tool schemas. Estimate the conversation content
      // actually sent so the usage tab can charge the user just for that.
      const promptContentTokens = estimatePromptContentTokens(
        requestInfo.messages,
      );
      timings.mark("providerStart");
      const generationStartedAt = Date.now();
      let toolCallCount = 0;
      let forcedFinalResponse = false;
      // The turn's running bill. Every step adds to it as it finishes, so the
      // total is correct for a turn that ran sixteen tool steps AND available
      // the moment a user hits stop.
      const meter = createTurnUsageMeter();
      const turnUsage = () => {
        const usage = meter.snapshot();
        // Custom catalog models bill a premium over the provider's reported
        // cost (whirl's own tiers keep their negotiated rates) — except on
        // Platinum, which pays the provider's own rate. Marked up BEFORE
        // finalize, same as the Image tier, so the deduction, the persisted
        // usageCost and the LLM analytics all agree on one number.
        const cost = modelConfig.custom
          ? usage.costUsd * customModelMarkupFor(isPlatinum)
          : usage.costUsd;
        return { ...usage, cost };
      };

      // Hand the turn's bookkeeping — LLM analytics, the usage deduction, the
      // memory write and auto-compaction — to a scheduled action so this one
      // returns without waiting on those external round trips. The reply is
      // persisted and terminal before this runs, so none of it is on the
      // user's path; runAfter(0) is durable and every charge is idempotent, so
      // a retry is safe.
      //
      // Called on BOTH terminal paths a user is charged for. A stopped turn
      // spent every token it spent — the partial reply is kept and shown —
      // so it settles the same way a completed one does.
      const scheduleFinalize = async (latencyMs: number) => {
        const { cost, ...usage } = turnUsage();
        const chargeId = billedElsewhere ? null : await replyBilling.bookModel({
          ...attempt,
          cost,
          usageFactor,
          worked: usage.steps > 0 || firstTextDeltaSeen,
        });
        // A step that finished without a price is a step we ate. Rare, and
        // invisible until now — worth a line in the logs when it happens.
        if (!billedElsewhere && usage.unpricedSteps > 0) {
          console.warn("turn_steps_missing_cost", {
            assistantId: requestInfo.assistantId,
            model: modelSlug,
            steps: usage.steps,
            unpricedSteps: usage.unpricedSteps,
            billedCostUsd: cost,
          });
        }
        try {
          await ctx.scheduler.runAfter(
            0,
            internal.replyJobs.finalizeAssistantTurn,
            {
              assistantId: requestInfo.assistantId,
              threadId: requestInfo.threadId,
              streamId: requestInfo.streamId,
              customerId,
              model: modelKey,
              modelSlug,
              ...(planProvider ? { planProvider } : {}),
              ...(keyProvider ? { keyProvider } : {}),
              isPaid,
              chargeReceipt: { chargeId },
              billingWorkspaceId: billingTarget?.workspaceId,
              skipBalanceCharge: !sharedBalance,
              unmetered: unmeteredTurn,
              incognito: requestInfo.incognito,
              memoryActive,
              memoryContainerTag,
              usageFactor,
              scaleFreeMessages,
              thinking: requestInfo.thinking,
              search: requestInfo.search,
              latencyMs,
              inputTokens: usage.inputTokens || undefined,
              outputTokens: usage.outputTokens || undefined,
              cost: billedElsewhere ? 0 : cost > 0 ? cost : undefined,
              // Capped: a single scheduled argument has to stay under Convex's
              // 1MB limit, and a long reply on top of a pasted document could
              // blow past it — taking the whole finalize, billing included,
              // down with it.
              ...finalizeWords({
                incognito: requestInfo.incognito,
                text,
                latestUserText: requestInfo.latestUserText,
                analyticsInput: buildAnalyticsInput(
                  systemPrompt,
                  requestInfo.messages,
                ),
              }),
              performance: timings.snapshot(),
            },
          );
        } catch (error) {
          // Nothing downstream of this ever runs, so a failure here is the one
          // way a settled turn still ends up unbilled. Say so by name.
          console.error("finalize_not_scheduled", {
            assistantId: requestInfo.assistantId,
            customerId,
            costUsd: cost,
            error: error instanceof Error ? error.message : String(error),
          });
        }
        timings.mark("scheduledFinalize");
      };

      // Emits a `$ai_generation` event to PostHog's LLM analytics. Best-effort
      // and awaited so the in-flight HTTP action isn't torn down mid-send.
      const modelAnalytics = replyModelAnalytics(planProvider, keyProvider);
      const captureGeneration = async (opts: {
        isError: boolean;
        inputTokens?: number;
        outputTokens?: number;
        cost?: number;
        // Honest generation wall-clock, captured the moment the stream drained.
        // Falls back to "now" for the error path, which has no clean end mark.
        latencyMs?: number;
      }) => {
        const latencyMs = opts.latencyMs ?? Date.now() - generationStartedAt;
        const performanceSnapshot = timings.snapshot();
        await Promise.all([
          captureAiGeneration({
            distinctId: customerId,
            traceId: requestInfo.assistantId,
            model: modelSlug,
            ...modelAnalytics.identity,
            spanName: "chat",
            input: [
              { role: "system", content: systemPrompt },
              ...requestInfo.messages,
            ],
            outputChoices: [{ role: "assistant", content: text }],
            inputTokens: opts.inputTokens,
            outputTokens: opts.outputTokens,
            totalCostUsd: billedElsewhere ? 0 : opts.cost,
            latencySeconds: latencyMs / 1000,
            isError: opts.isError,
            properties: {
              ...modelAnalytics.properties,
              thread_id: requestInfo.threadId,
              tier: modelKey,
              thinking: requestInfo.thinking,
              search: requestInfo.search,
              tool_calls: toolCallCount,
              tool_forced_final: forcedFinalResponse,
            },
          }),
          captureBackendPerformance({
            operation: "assistant_stream",
            outcome: opts.isError ? "error" : "stopped",
            durationMs: performanceSnapshot.total_ms,
            distinctId: customerId,
            properties: {
              ...performanceSnapshot,
              model: modelSlug,
              tier: modelKey,
              provider_duration_ms: latencyMs,
              thinking: requestInfo.thinking,
              search: requestInfo.search,
              tool_calls: toolCallCount,
            },
          }),
        ]);
      };

      // The span for the whole turn. Braintrust keys it on the assistant message
      // id, so the scheduled finalize action — a different isolate entirely —
      // can still merge the real cost and token counts into it once OpenRouter
      // settles. Everything the model does lands underneath: the generation, the
      // repair pass, every tool call. Inert when no API key is set.
      const turn = openBraintrustSpan({
        userId: customerId,
        eventId: requestInfo.assistantId,
        convoId: requestInfo.threadId,
        eventName: "chat_message",
        properties: {
          tier: modelKey,
          model: modelSlug,
          thinking: requestInfo.thinking,
          search: requestInfo.search,
          incognito: requestInfo.incognito,
        },
      });

      // A streaming turn outlives the call that starts it, and the repair pass
      // below belongs to it too, so the span is entered for the rest of this
      // action rather than wrapped around a single call.
      turn.enter();

      try {
        scheduleStopPoll();
        let modelMessages = requestInfo.messages as ModelMessage[];
        const { approvedCall } = requestInfo;
        if (approvedCall) {
          const { approvalId, integration, tool } = approvedCall;
          const callTool = applyAgentToolPolicy(activeAgent, mcpTools)[MCP_CALL_TOOL_NAME]?.execute;
          if (callTool) {
            await runMutation(internal.inference.addAssistantPhase, {
              ...attempt,
              phase: {
                kind: "mcp",
                contentOffset: text.length,
                pending: true,
                server: integration,
                tool,
                ...(approvedCall.partialApproval ? { approvalReceipt: true } : {}),
                ...resolveMcpLifecycleMetadata(requestInfo.mcpServers, integration, tool),
              },
              idempotencyKey: `approved:${approvalId}`,
            });
          }
          const result = await runApprovedCall(approvedCall, callTool);
          modelMessages = withApprovedResult(modelMessages, approvedCall, result);
        }
        ownWords.hearMessages(modelMessages, approvedCall?.integration);
        // Our sentences only: the lines naming their skills are their words.
        if (skillsNote) ownWords.hear(OWN_SKILLS_INTRO);
        ownWords.written.leave(requestInfo.said);
        ownWords.leaveMade([...requestInfo.threadDocuments, ...requestInfo.threadHtmlArtifacts]);

        const result = streamText({
          model: replyModel.model,
          abortSignal: abortController.signal,
          // No indefinite Thinking: a model or tool that goes silent this
          // long ends the turn with a readable error (turnErrors.ts) instead
          // of shimmering until the action dies. Tool calls have their own,
          // shorter deadlines, so a slow lookup never trips this.
          timeout: { chunkMs: MODEL_STALL_MS },
          system: systemPrompt,
          messages: withOwnSkillsNote(modelMessages, skillsNote),
          // Without an agent this is the full set; with one, only its
          // grants survive (integration calls pass the gate in the gateway).
          // Every tool re-checks access right before it runs; on a removed
          // seat the turn aborts, so no further model step is requested.
          tools: ownWords.listenTo(guardToolsWithAccess(applyAgentToolPolicy(activeAgent, {
            // The calculators are always available: models are unreliable at
            // arithmetic, so they can offload any maths to a deterministic
            // tool — `calculate` for one expression, `calculateBatch` for many.
            calculate: createCalculatorTool({ onResult: persistCalc }),
            calculateBatch: createBatchCalculatorTool({
              onResult: persistCalc,
            }),
            // Live weather (Open-Meteo). Always on, like the calculators — "here"
            // resolves from the user's shared coordinates when present,
            // otherwise their timezone city.
            getWeather: createWeatherTool({
              defaultLocation: {
                latitude: ctxLatitude,
                longitude: ctxLongitude,
                place: ctxPlace,
                timeZone: ctxTimeZone,
              },
              units: resolveWeatherUnits(ctxUnitsSystem, ctxLocale),
              locale: ctxLocale,
              shown: requestInfo.shownWeather,
              onResult: persistWeather,
              onNoResult: async () => {
                await runMutation(internal.inference.dropLastPendingWeather, attempt);
              },
            }),
            ...fesTools,
            [LOCATOR_TOOL_NAME]: locatorTool,
            ...storeSearchTool,
            ...fesData.tools,
            // Charts. Always on: the model writes a spec, the client draws
            // it, so a chart costs a few hundred tokens instead of a
            // hand-authored SVG — and comes out in the app's own palette,
            // light and dark.
            createChart: createChartTool({
              onResult: persistChart,
              onReject: async () => {
                await runMutation(internal.inference.dropLastPendingChart, attempt);
              },
              connectedIntegrations: mcpIntegrations.map((i) => i.name),
              // Reading the source once, here, is what makes a live chart
              // trustworthy: the model writes a field mapping without having
              // seen the response, so the tool fetches it and hands any
              // mismatch back for a retry instead of shipping an empty chart.
              readBinding: readIntegrationSource,
            }),
            // The integration store's shop window. On unless a workspace
            // admin turned Integrations off: the model
            // searches listings when the user needs an app that isn't
            // connected, and matches render as inline install cards. The
            // install flow itself carries the auth + paid gates, so free
            // users still get the discovery (and the upgrade path).
            ...(requestInfo.integrationsOff
              ? {}
              : {
                  suggestIntegrations: createSuggestIntegrationsTool({
                    search: (query) =>
                      ctx.runQuery(internal.integrationStore.searchForSuggestion, {
                        userId: customerId,
                        query,
                      }),
                    onResult: persistIntegrationSuggestion,
                  }),
                }),
            // The clarifying-question form. Always on: when a decision
            // genuinely needs the user's call, the model raises an
            // interactive form (choices, short text, or a file request)
            // that the composer morphs into; answers come back as the next
            // user message.
            [ASK_QUESTION_TOOL_NAME]: createAskUserQuestionTool({
              said: requestInfo.said,
              onResult: persistAskQuestion,
            }),
            // The user's own archives. Always on: with memory active the
            // query runs semantically over the Supermemory transcript store,
            // so "that thing we talked about last month" resolves however it
            // was worded; keyword BM25 stays the backstop for turns without
            // memory, for history that predates it, and for Supermemory
            // outages. The current thread is excluded — it's already in
            // context.
            searchChatHistory: createChatHistorySearchTool({
              semantic: memoryActive,
              search: async (query): Promise<ChatHistoryMatch[]> => {
                const keywordSearch = (): Promise<ChatHistoryMatch[]> =>
                  ctx.runQuery(internal.historySearch.searchMessages, {
                    userId: customerId,
                    query,
                    excludeThreadId: requestInfo.threadId,
                  });
                if (!memoryActive) return keywordSearch();

                let hits;
                try {
                  hits = await searchSupermemoryConversations({
                    containerTag: memoryContainerTag,
                    query,
                    excludeThreadId: requestInfo.threadId,
                    beforeRequest: () => access.allowed(),
                  });
                } catch (error) {
                  if (isAccessDenial(error)) throw error;
                  console.warn(
                    "Supermemory chat search failed; falling back to keyword search",
                    error instanceof Error ? error.message : error,
                  );
                  return keywordSearch();
                }
                if (hits.length === 0) return keywordSearch();

                // Titles come from live threads, which also drops hits whose
                // chat has since been deleted.
                const titles: Record<string, string> = await ctx.runQuery(
                  internal.historySearch.resolveThreadTitles,
                  {
                    userId: customerId,
                    threadIds: [...new Set(hits.map((hit) => hit.threadId))],
                  },
                );
                const matches = hits.flatMap<ChatHistoryMatch>((hit) => {
                  const threadTitle = titles[hit.threadId];
                  if (threadTitle === undefined) return [];
                  return [
                    {
                      threadTitle,
                      ...(hit.sentAt !== null ? { sentAt: hit.sentAt } : {}),
                      excerpt: hit.excerpt,
                    },
                  ];
                });
                return matches.length > 0 ? matches : keywordSearch();
              },
              onResult: persistHistorySearch,
            }),
            // Document authoring + revision. Markdown and raw code files share
            // the same streaming, editing, sharing, and branching lifecycle.
            createDocument: createDocumentTool({
              finalize: finalizeDocumentCall,
              onResult: persistDocument,
            }),
            createCodeDocument: createCodeDocumentTool({
              finalize: finalizeDocumentCall,
              onResult: persistDocument,
            }),
            editDocument: createEditDocumentTool({
              documents: requestInfo.threadDocuments,
              applyEdits: async ({ documentId, edits, shown }) =>
                runMutation(internal.documents.applyDocumentEdits, {
                  ...attempt,
                  documentId,
                  userId: customerId,
                  threadId: requestInfo.threadId,
                  edits,
                  shown,
                }),
              onResult: persistDocument,
              onNoChange: async () => {
                await runMutation(
                  internal.inference.dropPendingDocumentPhase,
                  { ...attempt, op: "edit" },
                );
              },
            }),
            // HTML artifacts: an inline visualization streamed into
            // the chat, a full standalone page streamed into the side panel —
            // both written directly by the main agent — and a find/replace
            // reviser for either.
            ...(artifactsEnabled
              ? {
                  createInlineHtml: createInlineHtmlTool({
                    finalize: (args) =>
                      finalizeHtmlCall({ ...args, mode: "inline" }),
                    onResult: persistHtml,
                  }),
                  createHtmlPage: createFullHtmlTool({
                    finalize: (args) =>
                      finalizeHtmlCall({ ...args, mode: "full" }),
                    onResult: persistHtml,
                  }),
                  // The React runtime: a JSX module the host compiles and
                  // mounts, and the only artifact that can read live data from
                  // the user's integrations. Its bindings are declared in the
                  // call and validated against what's actually connected — the
                  // artifact's own code never names an integration.
                  createReactArtifact: createReactArtifactTool({
                    connectedIntegrations: mcpIntegrations,
                    // Same reader the chart tool uses: every declared binding
                    // is executed before the artifact renders, so a wrong
                    // tool name costs the model a retry instead of costing
                    // the user a page of empty states.
                    readBinding: readIntegrationSource,
                    // A rejected call never reaches finalize, so the row and
                    // card opened on tool-input-start have to be settled here
                    // or they hang for the rest of the turn.
                    abort: settleOpenHtmlStream,
                    finalize: ({ toolCallId, title, code, mode, bindings }) =>
                      finalizeHtmlCall({
                        toolCallId,
                        title,
                        html: code,
                        mode,
                        runtime: "react",
                        bindings,
                      }),
                    onResult: ({ op, mode, htmlId, title }) =>
                      persistHtml({ op, mode, htmlId, title }),
                  }),
                  editHtml: createEditHtmlTool({
                    applyEdits: async ({ htmlId, edits }) =>
                      runMutation(internal.html.applyHtmlEdits, {
                        ...attempt,
                        htmlId,
                        userId: customerId,
                        threadId: requestInfo.threadId,
                        edits,
                      }),
                    onResult: persistHtml,
                    onNoChange: async () => {
                      await runMutation(
                        internal.inference.dropPendingHtmlPhase,
                        { ...attempt, op: "edit" },
                      );
                    },
                  }),
                }
              : {}),
            // Image painting (Turbo and up, same entitlement as the Image
            // tier): the model asks for a picture mid-reply and a background
            // worker paints it onto the message's `image` phase — the tool
            // returns instantly so a slow paint can't time the stream out.
            ...(imageToolAllowed
              ? {
                  generateImage: createGenerateImageTool({
                    start: startImagePaint,
                  }),
                }
              : {}),
            ...(exaApiKey
              ? {
                  fetchUrl: createWebFetchTool({
                    apiKey: exaApiKey,
                    links: () =>
                      ctx.runQuery(internal.inference.webLinks.forReply, {
                        assistantId: requestInfo.assistantId,
                        userId: customerId,
                      }),
                    onFetch: async ({
                      sources,
                      items,
                      costDollars,
                      callIdx,
                    }) => {
                      if (sharedBalance && isPaid && costDollars > 0) {
                        await chargeUsage(ctx, {
                          customerId: billingCustomerId,
                          workspaceId: billingTarget?.workspaceId,
                          idempotencyKey: `${requestInfo.assistantId}:${requestInfo.streamId}:fetch:${callIdx}`,
                          feature: SEARCH_FEATURE_ID,
                          amount: costDollars * usageFactor,
                          source: "web_fetch",
                          assistantId: requestInfo.assistantId,
                          assistantAttempt: { kind: "standard", id: requestInfo.streamId },
                          messageCost: costDollars,
                        });
                      }
                      await runMutation(
                        internal.inference.finalizeLastPendingFetch,
                        {
                          ...attempt,
                          sources,
                          items,
                        },
                      );
                      await captureServerEvent({
                        event: "web_fetch",
                        distinctId: customerId,
                        properties: {
                          pages: sources,
                          thread_id: requestInfo.threadId,
                        },
                      });
                    },
                  }),
                }
              : {}),
            ...(searchEnabled && exaApiKey
              ? {
                  answerQuestion: createExaAnswerTool({
                    apiKey: exaApiKey,
                    onAnswer: async ({
                      sources,
                      items,
                      costDollars,
                      callIdx,
                    }) => {
                      // Charge Exa's reported cost plan-first (via the `search`
                      // member feature) and overflow to the extra-usage bucket,
                      // matching how AI deductions bill provider-reported USD.
                      if (sharedBalance && isPaid && costDollars > 0) {
                        await chargeUsage(ctx, {
                          customerId: billingCustomerId,
                          workspaceId: billingTarget?.workspaceId,
                          idempotencyKey: `${requestInfo.assistantId}:${requestInfo.streamId}:search:${callIdx}`,
                          feature: SEARCH_FEATURE_ID,
                          amount: costDollars * usageFactor,
                          source: "web_search",
                          assistantId: requestInfo.assistantId,
                          assistantAttempt: { kind: "standard", id: requestInfo.streamId },
                          messageCost: costDollars,
                        });
                      }
                      await runMutation(
                        internal.inference.finalizeLastPendingSearch,
                        {
                          ...attempt,
                          sources,
                          items,
                        },
                      );
                    },
                  }),
                }
              : {}),
            // The gateway to the user's own integrations (MCP servers):
            // mcp_list_tools + mcp_call_tool. The real tools are discovered on demand.
            ...mcpTools,
            // The skills gateway: load_skill pulls a skill's instruction text
            // in on demand. Always wired, since the built-in FM playbooks are
            // listed for every user.
            ...skillTools,
          }), {
            check: () => access.allowed(),
            onDenied: () => access.deny(),
          })),
          // A tool runs once the loop below has read its call.
          onToolExecutionStart: ({ toolCall }) =>
            toolStarts.wait(toolCall.toolCallId),
          prepareStep: ({ steps, messages }) => {
            const replay = replyModel.replayMessages
              ? { messages: replyModel.replayMessages(messages) }
              : {};
            // Loop control is progress-based, not count-based: every tool
            // stays available for the whole tool phase (retiring one mid-task
            // strands the model and it narrates instead of answering).
            // Repeated identical calls draw a pointed warning; persistent
            // repetition, a runaway call count, or reaching the step ceiling
            // reserve the next step for a tool-free final answer, so a turn
            // can never end guillotined mid-loop with no reply.
            const decision = decideToolStep(steps, {
              maxSteps: TOOL_MAX_STEPS,
            });
            toolCallCount = decision.totalToolCalls;
            if (steps.length === 0 && serviceRoute === "safety-first") {
              return { ...replay, toolChoice: "none" };
            }
            if (steps.length === 0 && canForceFirstTool && firstTool) {
              return {
                ...replay,
                toolChoice: { type: "tool", toolName: firstTool },
              };
            }
            // Once a question form is up, the turn must end so the user can
            // answer it — cut tools and have the model sign off in a line.
            // Same for an approval card: the user has to answer it first.
            if (approvalRequested) {
              return {
                ...replay,
                activeTools: [] as never[],
                toolChoice: "none",
                system: `${systemPrompt}\n\n${APPROVAL_WRAPUP_INSTRUCTION}`,
              };
            }
            // Only a form that is really up: after one that couldn't be shown
            // the model asks in text.
            if (askedUserQuestion) {
              return {
                ...replay,
                activeTools: [] as never[],
                toolChoice: "none",
                system: `${systemPrompt}\n\n${ASK_QUESTION_WRAPUP_INSTRUCTION}`,
              };
            }
            if (decision.forceFinalResponse) {
              forcedFinalResponse = true;
              return {
                ...replay,
                activeTools: [] as never[],
                toolChoice: "none",
                system: `${systemPrompt}\n\n${FINAL_RESPONSE_SYSTEM_INSTRUCTION}`,
              };
            }
            if (decision.repeatedTools.length > 0) {
              return {
                ...replay,
                system: `${systemPrompt}\n\n${buildRepeatedCallsInstruction(
                  decision.repeatedTools,
                )}`,
              };
            }
            return replay;
          },
          stopWhen: stepCountIs(TOOL_MAX_STEPS),
          providerOptions: replyModel.providerOptions,
        });

        // Whether the model quit before saying its answer was done.
        let cutShort = false;
        for await (const part of result.fullStream) {
          if (stopped) break;
          replyStarted ||= startsReply(part, requestInfo.thinking);

          switch (part.type) {
            case "start-step":
              await writeText(foodSafety.step());
              stepOutput.start();
              plainDashes = createPlainDashes();
              chunks.startStep();
              break;
            case "finish-step": {
              // Each step adds its own tokens and any provider-reported cost.
              meter.recordStep(billedElsewhere ? { usage: part.usage } : part);
              cutShort = endedCutShort(part);
              if (protectStepText) {
                await appendVisibleText(stepOutput.finish(part.finishReason));
              }
              await showWaitingText();
              break;
            }
            // When the thinking toggle is off, drop reasoning parts entirely:
            // a model may still reason despite the per-model off config (Auto
            // can route anywhere), and the user asked not to see it.
            case "reasoning-start":
              if (!requestInfo.thinking) break;
              await startReasoning();
              break;
            case "reasoning-delta":
              if (!requestInfo.thinking) break;
              if (!reasoningActive) await startReasoning();
              reasoningText += thoughtGuard.push(ownWords.thought.push(part.text));
              break;
            case "reasoning-end":
              if (!requestInfo.thinking) break;
              await endReasoning();
              break;
            case "tool-input-start": {
              stepOutput.markToolCall();
              // The model has started writing a tool call. Close any open
              // reasoning and, only for tools that have a visible indicator,
              // show it immediately so it doesn't flicker off mid-call.
              await endReasoning();
              await showWaitingText();
              if (withheld(part.toolName)) break;
              await writeText(foodSafety.toolCall(part.toolName));
              // createDocument streams its body in as the tool-call input. Open
              // the row up front (empty, "streaming") so the inline card + panel
              // can latch on and watch it fill in; the tool-input-delta case
              // patches it, finalizeDocumentCall closes it out. The pending phase
              // carries the documentId so the card can auto-open the live row.
              if (
                part.toolName === "createDocument" ||
                part.toolName === "createCodeDocument"
              ) {
                // The stream parts key tool calls by `id`; it's the same value
                // the tool's execute() receives as `toolCallId`, so the row we
                // open here is the row finalizeDocumentCall closes out.
                await openDocStream(
                  part.id,
                  part.toolName === "createCodeDocument" ? "code" : "markdown",
                );
                break;
              }
              // createInlineHtml and createHtmlPage stream their bodies in
              // just like createDocument.
              if (part.toolName === "createInlineHtml") {
                await openHtmlStream(part.id, "inline");
                break;
              }
              if (part.toolName === "createHtmlPage") {
                await openHtmlStream(part.id, "full");
                break;
              }
              // createReactArtifact streams its module the same way. Its mode
              // arrives inside the input, so the row opens as "inline" — the
              // common case — and the finalize below moves it if the model
              // asked for a full pane.
              if (part.toolName === "createReactArtifact") {
                await openHtmlStream(part.id, "inline", "react");
                break;
              }
              // MCP gateway calls open pending phases below, anonymously — the
              // integration name (and the called tool, when applicable) lives
              // in the input that's about to stream.
              if (isMcpToolName(part.toolName)) {
                mcpPhaseStreams.set(part.id, {
                  raw: "",
                  described: false,
                  gatewayTool: part.toolName,
                });
              }
              // Only the explicit search and calculator tools get a live
              // indicator. Anything we can't positively identify shows nothing
              // (just the loading dots if there's a gap) — never a stray
              // "Calculating" row. The calc chip still appears afterward via
              // finalizeLastPendingCalc's append fallback when no pending
              // phase exists.
              const toolPhase =
                searchEnabled && part.toolName === "answerQuestion"
                  ? ({
                      kind: "search" as const,
                      sources: 0,
                      contentOffset: text.length,
                      pending: true,
                    })
                  : part.toolName === "fetchUrl"
                    ? ({
                        kind: "fetch" as const,
                        sources: 0,
                        contentOffset: text.length,
                        pending: true,
                      })
                    : part.toolName === "calculate" ||
                        part.toolName === "calculateBatch"
                      ? ({
                          kind: "calc" as const,
                          contentOffset: text.length,
                          pending: true,
                        })
                      : part.toolName === "getWeather"
                        ? ({
                            kind: "weather" as const,
                            contentOffset: text.length,
                            pending: true,
                          })
                        : isFesToolName(part.toolName)
                          ? ({
                              kind: FES_TOOLS[part.toolName].phase,
                              contentOffset: text.length,
                              pending: true,
                              toolCallId: part.id,
                            })
                        : part.toolName === LOCATOR_TOOL_NAME
                          ? ({
                              kind: "fes_locator" as const,
                              contentOffset: text.length,
                              pending: true,
                              toolCallId: part.id,
                            })
                        : part.toolName === STORE_SEARCH_TOOL_NAME
                          ? ({
                              kind: "fes_products" as const,
                              contentOffset: text.length,
                              pending: true,
                              toolCallId: part.id,
                            })
                        : part.toolName === "createChart"
                          ? ({
                              kind: "chart" as const,
                              contentOffset: text.length,
                              pending: true,
                            })
                        : part.toolName === "generateImage"
                          ? ({
                              kind: "image" as const,
                              contentOffset: text.length,
                              pending: true,
                            })
                        : part.toolName === "searchChatHistory"
                          ? ({
                              kind: "history" as const,
                              contentOffset: text.length,
                              pending: true,
                            })
                        : part.toolName === "suggestIntegrations"
                          ? ({
                              kind: "integrationSuggestion" as const,
                              contentOffset: text.length,
                              pending: true,
                            })
                        : part.toolName === ASK_QUESTION_TOOL_NAME
                          ? ({
                              kind: "question" as const,
                              contentOffset: text.length,
                              pending: true,
                            })
                        : part.toolName === "editDocument"
                          ? ({
                              kind: "document" as const,
                              op: "edit" as const,
                              contentOffset: text.length,
                              pending: true,
                            })
                          : part.toolName === "editHtml"
                            ? ({
                                kind: "html" as const,
                                op: "edit" as const,
                                contentOffset: text.length,
                                pending: true,
                              })
                            : part.toolName === LOAD_SKILL_NAME
                                ? ({
                                    kind: "skill" as const,
                                    contentOffset: text.length,
                                    pending: true,
                                  })
                              : isMcpToolName(part.toolName)
                                ? ({
                                    kind: "mcp" as const,
                                    contentOffset: text.length,
                                    pending: true,
                                  })
                                : fesData.pendingPhase(part.toolName, part.id, text.length);
              if (toolPhase) {
                openedPhases.set(part.id, toolPhase);
                await runMutation(internal.inference.addAssistantPhase, {
                  ...attempt,
                  phase: toolPhase,
                  idempotencyKey: `tool:${part.id}`,
                });
              }
              break;
            }
            case "tool-input-delta": {
              // Stream createDocument's body into its row as the JSON input
              // arrives: accumulate the raw input text, pull the partial title +
              // content out of it, and patch the row (throttled — the model
              // emits many tiny deltas). finalizeDocumentCall writes the complete
              // body afterward, so a dropped final delta never loses content.
              const docStream = docStreams.get(part.id);
              if (docStream) {
                docStream.raw += part.delta;
                const nextTitle =
                  extractStreamingField(docStream.raw, "title") ??
                  docStream.title;
                const nextContent =
                  extractStreamingField(docStream.raw, "content") ??
                  docStream.content;
                const nextFileName =
                  docStream.format === "code"
                    ? (extractStreamingField(docStream.raw, "fileName") ??
                      docStream.fileName)
                    : docStream.fileName;
                const nextLanguage =
                  docStream.format === "code"
                    ? (extractStreamingField(docStream.raw, "language") ??
                      docStream.language)
                    : docStream.language;
                if (
                  nextTitle === docStream.title &&
                  nextContent === docStream.content &&
                  nextFileName === docStream.fileName &&
                  nextLanguage === docStream.language
                ) {
                  break;
                }
                docStream.title = nextTitle;
                docStream.content = nextContent;
                docStream.fileName = nextFileName;
                docStream.language = nextLanguage;
                if (
                  Date.now() - docStream.lastFlush >=
                  streamFlushIntervalMs(nextContent.length)
                ) {
                  await flushDocStream(docStream);
                }
                break;
              }
              // createInlineHtml streams the same way; its body field is
              // `html`, a react module's is `code`.
              const htmlStream = htmlStreams.get(part.id);
              if (htmlStream) {
                htmlStream.raw += part.delta;
                // A react artifact declares its mode inside the input, and the
                // row was opened inline because that's the common case. The
                // field closes long before the module does, so promote the row
                // (and the pending card) the moment it says "full" — otherwise
                // a dashboard streams into an inline card and jumps to the
                // panel only at the very end.
                /* Bounded to the head of the input on purpose: this scans the
                   whole accumulated string, and `mode` is declared before the
                   module body, so scanning past the first few KB would be
                   quadratic work for a field that can no longer appear. */
                if (
                  htmlStream.runtime === "react" &&
                  htmlStream.mode !== "full" &&
                  htmlStream.raw.length < 4_000
                ) {
                  const declaredMode = extractCompleteField(
                    htmlStream.raw,
                    "mode",
                  );
                  if (declaredMode === "full" && htmlStream.htmlId) {
                    htmlStream.mode = "full";
                    await runMutation(
                      internal.inference.promoteStreamingArtifactToFull,
                      {
                        ...attempt,
                        htmlId: htmlStream.htmlId,
                      },
                    );
                  }
                }
                const nextTitle =
                  extractStreamingField(htmlStream.raw, "title") ??
                  htmlStream.title;
                const nextContent =
                  extractStreamingField(htmlStream.raw, htmlStream.bodyField) ??
                  htmlStream.content;
                if (
                  nextTitle === htmlStream.title &&
                  nextContent === htmlStream.content
                ) {
                  break;
                }
                htmlStream.title = nextTitle;
                htmlStream.content = nextContent;
                if (
                  Date.now() - htmlStream.lastFlush >=
                  streamFlushIntervalMs(nextContent.length)
                ) {
                  await flushHtmlStream(htmlStream);
                }
                break;
              }
              // MCP gateway inputs lead with the integration name. Stamp it
              // onto the pending phase as soon as it closes; actual calls also
              // wait for their tool name, while discovery uses its gateway
              // name so it can settle as "Checked <integration>".
              const mcpStream = mcpPhaseStreams.get(part.id);
              if (mcpStream && !mcpStream.described) {
                mcpStream.raw += part.delta;
                const integration = extractCompleteField(
                  mcpStream.raw,
                  "integration",
                );
                const toolField =
                  mcpStream.gatewayTool === MCP_CALL_TOOL_NAME
                    ? extractCompleteField(mcpStream.raw, "tool")
                    : MCP_LIST_TOOLS_NAME;
                if (integration && toolField) {
                  mcpStream.described = true;
                  mcpStream.raw = "";
                  const lifecycle = resolveMcpLifecycleMetadata(
                    requestInfo.mcpServers,
                    integration,
                    toolField,
                  );
                  await runMutation(
                    internal.inference.describeLastPendingMcp,
                    {
                      ...attempt,
                      server: integration,
                      tool: toolField,
                      ...lifecycle,
                    },
                  );
                }
                break;
              }
              break;
            }
            case "tool-call": {
              stepOutput.markToolCall();
              await showWaitingText();
              if (withheld(part.toolName)) break;
              await writeText(foodSafety.toolCall(part.toolName));
              // Some providers deliver a createDocument call complete, without
              // ever emitting tool-input-start/delta. Open the row + pending
              // phase here so its progress bar still shows while execute writes
              // the body. No-op when the streaming path already opened it.
              if (
                part.toolName === "createDocument" ||
                part.toolName === "createCodeDocument"
              ) {
                await openDocStream(
                  part.toolCallId,
                  part.toolName === "createCodeDocument" ? "code" : "markdown",
                );
              }
              if (part.toolName === "createInlineHtml") {
                await openHtmlStream(part.toolCallId, "inline");
              }
              if (part.toolName === "createHtmlPage") {
                await openHtmlStream(part.toolCallId, "full");
              }
              if (part.toolName === "createReactArtifact") {
                const declared = (part.input as { mode?: string } | undefined)
                  ?.mode;
                await openHtmlStream(
                  part.toolCallId,
                  declared === "full" ? "full" : "inline",
                  "react",
                );
              }
              // Parsed MCP gateway inputs are the backstop for providers that
              // deliver a call in one shot instead of streaming its fields.
              if (isMcpToolName(part.toolName)) {
                const described =
                  mcpPhaseStreams.get(part.toolCallId)?.described;
                mcpPhaseStreams.delete(part.toolCallId);
                const input = part.input as
                  | { integration?: string; tool?: string }
                  | undefined;
                // A call with the wrong input is refused, so it names no app.
                const refused =
                  part.invalid || typeof input?.integration !== "string";
                if (!described && !refused && input?.integration) {
                  const toolName =
                    part.toolName === MCP_CALL_TOOL_NAME
                      ? input.tool
                      : MCP_LIST_TOOLS_NAME;
                  const lifecycle = toolName
                    ? resolveMcpLifecycleMetadata(
                        requestInfo.mcpServers,
                        input.integration,
                        toolName,
                      )
                    : {};
                  await runMutation(
                    internal.inference.describeLastPendingMcp,
                    {
                      ...attempt,
                      server: input.integration,
                      ...(part.toolName === MCP_CALL_TOOL_NAME
                        ? input.tool
                          ? { tool: input.tool }
                          : {}
                        : { tool: MCP_LIST_TOOLS_NAME }),
                      ...lifecycle,
                    },
                  );
                }
              }
              toolStarts.release(part.toolCallId);
              break;
            }
            case "text-delta": {
              if (!part.text) break;
              if (protectStepText) {
                stepOutput.add(part.text);
                break;
              }
              await appendVisibleText(part.text);
              break;
            }
            case "tool-error": {
              stepOutput.markToolCall();
              // A tool call died inside the SDK (invalid input, an executor
              // that threw past its own catch). The model sees the error and
              // keeps going, but this must never be invisible to us: log it,
              // and for generateImage settle the pending phase with the
              // reason so the user gets a "couldn't paint" chip instead of a
              // card that silently evaporates at turn end.
              const toolErrorMessage =
                part.error instanceof Error
                  ? part.error.message
                  : String(part.error);
              console.error(
                privacy.isPrivate
                  ? "tool call failed"
                  : `tool call failed (${part.toolName})`,
                errorForLog(part.error, privacy),
              );
              if (withheld(part.toolName)) break;
              // A document/html create whose input broke mid-flight (usually a
              // truncated or malformed JSON body on a very large artifact) is
              // NOT lost: the body already streamed into the live row, so
              // salvage it into a finished artifact instead of letting the
              // card and row rot in their in-progress state.
              if (
                part.toolName === "createDocument" ||
                part.toolName === "createCodeDocument"
              ) {
                await settleOpenDocStream(part.toolCallId);
                break;
              }
              if (
                part.toolName === "createInlineHtml" ||
                part.toolName === "createHtmlPage" ||
                part.toolName === "createReactArtifact"
              ) {
                await settleOpenHtmlStream(part.toolCallId);
                break;
              }
              if (part.toolName === "generateImage") {
                await runMutation(
                  internal.inference.finalizeLastPendingImage,
                  {
                    assistantId: requestInfo.assistantId,
                    expectedStreamId: streamId,
                    ok: false,
                    error: toolErrorMessage,
                    contentOffset: text.length,
                  },
                );
                break;
              }
              const opened = openedPhases.get(part.toolCallId);
              if (opened) {
                await runMutation(internal.inference.dropPendingToolPhase, {
                  ...attempt,
                  opened,
                });
              }
              break;
            }
            case "error":
              // The provider's own failure; its message is shown only when
              // it really is one (turnErrors.ts).
              throw providerStreamError(part.error);
            case "abort":
              // Silent past MODEL_STALL_MS. A Stop ends the loop above.
              cutShort = true;
              break;
            default:
              break;
          }
        }

        // Token stream drained. Stop the background stop-poll and capture the
        // honest generation wall-clock RIGHT NOW — before any settle or
        // bookkeeping mutation runs — so the response-time stat reflects the
        // model, not the analytics POST + billing round trips that follow.
        stopStopPoll();
        const generationDurationMs = Date.now() - generationStartedAt;

        // The stream can end while a reasoning block is still open (e.g. a
        // reasoning-only step); finalize it so it doesn't stay pending.
        timings.mark("providerDone");
        await endReasoning();
        // A stopped reply keeps only what was on screen.
        if (!stopped) {
          await showWaitingText();
          await showHeldText();
        }

        // An empty reply is repaired with one or two more model requests.
        // Re-read access first; a denial ends the turn here as a stop.
        if (!stopped && foodSafety.nothingElse(text) && !askedUserQuestion) {
          await access.allowed();
        }

        // Settles a stopped turn: a user stop, or access that ended (then
        // persistStopped writes the notice instead of a stopped reply).
        const settleStopped = async () => {
          await finalizeOpenDocStreams();
          await finalizeOpenHtmlStreams();
          await persistStopped();
          // Straight off the meter rather than off `result.usage`: the stream
          // was abandoned mid-flight, so the SDK's aggregate promise may never
          // resolve — and the steps that DID finish are the ones we owe for.
          const usage = meter.snapshot();
          await bestEffort(
            "stopped assistant stats persistence",
            runMutation(internal.inference.setAssistantStats, {
              ...attempt,
              outputTokens: usage.outputTokens || undefined,
              durationMs: generationDurationMs,
              inputTokens: usage.inputTokens || undefined,
              promptContentTokens,
              personalUsageSource: usage.steps > 0 || firstTextDeltaSeen ? personalUsageSource : undefined,
            }),
          );
          timings.mark("stopped");
          await scheduleFinalize(generationDurationMs);
          await bestEffort(
            "stopped generation analytics",
            captureGeneration({
              isError: false,
              inputTokens: usage.inputTokens || undefined,
              outputTokens: usage.outputTokens || undefined,
              latencyMs: generationDurationMs,
            }),
          );
          timings.log("stopped", true);
        };
        if (stopped) {
          await settleStopped();
          return;
        }

        // Half an answer isn't a finished one. With nothing written, the
        // repair below gets a go first. A question form that is up is the
        // whole reply, and only a finished one can be answered.
        if (cutShort && !foodSafety.nothingElse(text) && !askedUserQuestion) {
          throw new ReplyCutShortError();
        }

        // A turn can end with nothing to show two ways: the model spends every
        // step on tool calls and never writes an answer, or it simply stops
        // with an empty body. The second one arrives as `finishReason: "stop"`
        // and no error at all — a success everywhere above this line — so
        // neither shape is trusted: no visible text means the turn failed,
        // whatever the provider called it. Both are repaired the same way, by
        // regenerating the answer from completed tool results with reasoning
        // excluded and no tools exposed. What a reply is allowed to *say* is
        // never grounds for discarding it; that's the system prompt's job.
        // A turn that raised a question form is allowed to end wordless —
        // the form IS the reply, and a repair pass would answer the model's
        // own questions instead of the user.
        const noVisibleReply = foodSafety.nothingElse(text) && !askedUserQuestion;
        if (noVisibleReply) {
          const finishReason = await bestEffort(
            "AI SDK finish reason",
            Promise.resolve(result.finishReason),
          );
          console.warn("regenerating_final_reply", {
            assistantId: requestInfo.assistantId,
            threadId: requestInfo.threadId,
            model: modelKey,
            toolCalls: toolCallCount,
            finishReason,
          });
          const completedSteps = await result.steps;
          const stepMessages = completedSteps.flatMap((step) =>
            step.toolCalls.length > 0 ? step.response.messages : [],
          );
          const toolMessages = replyModel.replayMessages?.(stepMessages) ?? stepMessages;
          // The turn's span is still current, so the repair's own spans nest
          // under it as named sub-steps rather than opening orphaned traces.
          // This never throws — worst case it hands back a written-by-hand
          // line — so a failed repair can't mark an already-finished
          // generation as an errored turn.
          const repair = await repairFinalReply({
            model: replyModel.model,
            repair: replyModel.repair,
            systemPrompt,
            messages: [
              ...modelMessages,
              ...toolMessages,
            ],
            toolNames: completedSteps.flatMap((step) =>
              step.toolCalls.flatMap((call) => call?.toolName ?? []),
            ),
            trace: {
              incognito: requestInfo.incognito,
              userId: customerId,
              assistantId: requestInfo.assistantId,
              threadId: requestInfo.threadId,
              tier: modelKey,
              modelSlug,
              toolCalls: toolCallCount,
            },
          });
          // A repair is one or two more paid requests on top of the turn that
          // needed repairing — including the ones that came back empty.
          meter.recordSideCall(repair.usage);
          // The gate refused a repair request (access ended mid-repair): the
          // usage above still bills, and the turn ends with the notice instead
          // of the hand-written fallback.
          if (access.denied) {
            await settleStopped();
            return;
          }
          // Braintrust had no idea any of this happened: the turn's spans were
          // all green and its `error` was empty, because nothing ever threw.
          // Say it plainly on the root span instead — an empty reply is the
          // failure, and the repair's shape is how it was (or wasn't) saved.
          const emptyAttempts = repair.attempts.filter(
            (attempt) => attempt.empty,
          );
          turn.log({
            ...(repair.source === "fallback"
              ? { error: `${EMPTY_REPLY_FAILURE}: repair produced no text` }
              : {}),
            metadata: {
              failure_type: EMPTY_REPLY_FAILURE,
              finish_reason: finishReason,
              tool_calls: toolCallCount,
              repair_attempts: repair.attempts.length,
              repair_source: repair.source,
              empty_providers: emptyAttempts
                .map((attempt) => attempt.provider ?? "unknown")
                .join(","),
            },
          });
          if (repair.source === "fallback") {
            console.error("final_reply_unrecoverable", {
              assistantId: requestInfo.assistantId,
              threadId: requestInfo.threadId,
              model: modelSlug,
              finishReason,
              attempts: repair.attempts,
            });
            // The reply settles as complete, with a line saying it came back
            // empty, so failTurnForStream never gives the message back.
            if (freeTier) {
              await bestEffort(
                "free message return",
                runMutation(internal.freeTier.usage.returnForStream, {
                  streamId,
                }),
              );
            }
          }
          await bestEffort(
            "empty reply analytics",
            captureServerEvent({
              event: "empty_model_response",
              distinctId: customerId,
              properties: {
                thread_id: requestInfo.threadId,
                model: modelSlug,
                tier: modelKey,
                finish_reason: finishReason,
                tool_calls: toolCallCount,
                repair_source: repair.source,
                recovered: repair.source !== "fallback",
              },
            }),
          );
          await appendVisibleText(repair.text);
          await showWaitingText();
          await showHeldText();
          if (foodSafety.nothingElse(text)) await writeText(NOTHING_OF_ITS_OWN);
        }

        // A count from part of an app's list never goes out as the full one.
        await appendVisibleText(partialListLine(text));
        await showWaitingText();
        await showHeldText();

        // Someone who asked for a product gets the stores, even from a model
        // that only asked something back. Agents don't have the store search.
        if (product) {
          await bestEffort(
            "store search offer",
            runMutation(internal.storeSearch.claim.offer, {
              ...attempt,
              userId: customerId,
              contentOffset: text.length,
              product,
            }),
          );
        }

        // Persist the terminal chat state before usage, analytics, memory, or
        // compaction. Those are useful side effects, but they must never keep
        // the composer or message row in a live state after text has finished.
        await persistComplete();
        timings.mark("persistComplete");

        // The provider's usage report, for the token breakdown under the
        // message. The turn's COST comes off the meter instead: this promise
        // carries only the last step's metadata, so billing off it charged an
        // agentic turn for its closing paragraph and nothing else.
        const usage = await bestEffort(
          "AI SDK usage",
          Promise.resolve(result.usage),
        );

        // Persist the per-response stats ("Show stats") right after the message
        // settles and BEFORE the analytics + billing round trips below — those
        // are slow best-effort side effects that must never delay or inflate the
        // response-time number. durationMs is the honest generation time.
        await bestEffort(
          "assistant stats persistence",
          runMutation(internal.inference.setAssistantStats, {
            ...attempt,
            outputTokens: usage?.outputTokens,
            durationMs: generationDurationMs,
            inputTokens: usage?.inputTokens,
            cacheReadTokens: usage?.inputTokenDetails?.cacheReadTokens,
            cacheWriteTokens: usage?.inputTokenDetails?.cacheWriteTokens,
            totalTokens: usage?.totalTokens,
            promptContentTokens,
            personalUsageSource,
          }),
        );

        await scheduleFinalize(generationDurationMs);
        timings.log("completeWithSideEffects");
      } catch (error) {
        // Aborting the model request to honor a user stop surfaces here as an
        // error; persist the partial response as "stopped" rather than failing.
        stopStopPoll();
        // A guarded write (membership re-read in its own transaction) or the
        // gate itself refused: the turn ends like a stop, with the notice.
        if (isAccessDenial(error)) access.deny();
        // A write can find the reply over before the poll does: refused, or
        // failing because a deleted reply's stream is gone with it. Nothing has
        // cancelled the model's request yet.
        if (!stopped && !terminalStatusWritten && (isReplyEnded(error) || (await isReplyOver()))) {
          stopped = true;
          cancelRequest();
        }
        await finalizeOpenDocStreams();
        await finalizeOpenHtmlStreams();
        if (stopped || abortController.signal.aborted) {
          await persistStopped();
          timings.mark("stopped");
          await scheduleFinalize(Date.now() - generationStartedAt);
          const performanceSnapshot = timings.snapshot();
          await bestEffort(
            "stopped stream performance analytics",
            captureBackendPerformance({
              operation: "assistant_stream",
              outcome: "stopped",
              durationMs: performanceSnapshot.total_ms,
              distinctId: customerId,
              properties: {
                ...performanceSnapshot,
                model: modelSlug,
                tier: modelKey,
              },
            }),
          );
          timings.log("stopped", true);
          return;
        }
        if (terminalStatusWritten) {
          console.error(
            "Post-stream side effect failed",
            errorForLog(error, privacy),
          );
          timings.mark("postStreamError");
          const performanceSnapshot = timings.snapshot();
          await bestEffort(
            "post-stream performance analytics",
            captureBackendPerformance({
              operation: "assistant_stream",
              outcome: "error",
              durationMs: performanceSnapshot.total_ms,
              distinctId: customerId,
              properties: {
                ...performanceSnapshot,
                model: modelSlug,
                tier: modelKey,
                stage: "post_stream",
              },
            }),
          );
          timings.log("postStreamError", true);
          return;
        }
        // Both writes below find nothing to change once the reply has moved.
        if (!replyStarted) await moveIfRanOut(ctx, { ...attempt, userName, route, error });
        await runMutation(internal.inference.clearPendingPhases, attempt);
        await runMutation(internal.streamWatchdog.failTurnForStream, {
          streamId,
          // Cards already saved on the message stay; only the reply text
          // says what went wrong (turnErrors.ts).
          content: await failureReply(error),
          written: error instanceof ReplyCutShortError ? text : undefined,
        });
        timings.mark("error");
        // Nobody is charged for it, but someone's own key still paid for the
        // steps that finished. With billing on, Usage lists only charges.
        const { cost, inputTokens, outputTokens } = turnUsage();
        if (!autumn && cost > 0) {
          await bestEffort(
            "failed reply usage",
            runMutation(internal.inference.setAssistantStats, {
              ...attempt,
              usageCost: cost,
              inputTokens,
              outputTokens,
              promptContentTokens,
            }),
          );
        }
        await captureGeneration({
          isError: true,
          ...(billedElsewhere ? { inputTokens, outputTokens } : {}),
        });
        timings.log("error", true);
        throw turnFailure(error, privacy);
      } finally {
        // Completed turn, user stop, provider error — the span closes on all
        // three. Finalize merges the settled cost and token counts into it
        // afterwards, keyed on the assistant message id.
        turn.end();
      }
    })();
    // The turn finished (including graceful stop/error paths that persisted
    // their own terminal status) — flush the tail and mark the stream done.
    await chunks.finish();
  } catch (error) {
    await chunks.fail();
    throw error;
  } finally {
    await replyBilling.release();
    // Convex disposes the isolate the moment this action returns, and Braintrust
    // batches in the background — whatever hasn't shipped by now never will.
    // Every exit funnels through here: completed turn, user stop, provider
    // error.
    await flushBraintrust();
  }
}

/**
 * Stores one painted image together with its pending uploads row
 * (inference:storeGeneratedImage), or, when it is too big for a mutation,
 * stores it and writes the row in the very next call
 * (inference:adoptGeneratedImage; if that fails, an expired row for
 * `userId` and a delete, via storeThenRegister). Null when the reply is
 * already gone.
 */
async function storeGeneratedImageFile(
  ctx: ActionCtx,
  runMutation: ReturnType<typeof createMutationQueue>,
  userId: string,
  attempt: ReplyAttempt,
  blob: Blob,
  mediaType: string,
): Promise<Id<"_storage"> | null> {
  if (blob.size <= INLINE_STORE_MAX_BYTES) {
    return await runMutation(internal.inference.storeGeneratedImage, {
      ...attempt,
      bytes: await blob.arrayBuffer(),
      contentType: blob.type || mediaType,
    });
  }
  return await storeThenRegister(ctx, userId, blob, (storageId) =>
    runMutation(internal.inference.adoptGeneratedImage, { ...attempt, storageId }),
  );
}
