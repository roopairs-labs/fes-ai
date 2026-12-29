import type { ModelMessage, UserContent } from "ai";

import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { httpAction as publicHttpAction } from "./_generated/server";
import { createReplyBilling } from "./billing/replyHolds";
import { WORKSPACE_BILLING_UNAVAILABLE, workspaceBillingEnabled, workspaceBillingTarget } from "./billing/workspace";
import { untracedStreamText } from "./braintrust";
import {
  AI_COST_FEATURE_ID,
  createBillingClient,
  createOpenRouterChatModel,
  customModelMarkupFor,
  isUnmeteredPlatinumTurn,
  MODEL_IDS,
  readPlanState,
  readReplyBalanceCustomer,
  reasoningOffOptionsFor,
  REPLY_BALANCE_UNAVAILABLE,
  resolveModelKey,
  snapshotPlanState,
  UNBILLED_PLAN_STATE,
} from "./inference/billing";
import { toContentParts } from "./inference/attachments";
import { capabilityGateOn } from "./inference/capabilityGates";
import { isFreeTierTurn } from "./freeTier/policy";
import { isClearedForLockedThread } from "./lockedPolicy";
import { LOCKED_PAGE_OUT_OF_DATE } from "./lockedThreads";
import { createFireGuard, fireReply } from "./inference/fireGuard";
import { withPraiseInPlainWords } from "./inference/fireTalk";
import { createPlainDashes } from "./inference/plainDashes";
import {
  endedCutShort,
  errorForLog,
  providerStreamError,
  ReplyCutShortError,
} from "./inference/turnErrors";
import { createTurnUsageMeter } from "./inference/turnUsage";
import { buildLockedSystemPrompt } from "./prompts";
import { sendCharge } from "./usageLedger";
import { rejectedKeyProblem } from "./modelKeys/rejection";
import {
  modelKeySentinel,
  resolveOpenRouterKey,
  savedKeyProblem,
} from "./modelKeys/resolve";
import { ACCESS_ENDED_NOTICE, httpAction } from "./membership/guard";
import {
  AccessEndedError,
  createAccessGate,
  gatedFetch,
} from "./membership/accessGate";
import { retryTransient } from "./inference/transient";
import { quoteCopiedMessages } from "./sharing/sharedHistory";
import {
  inlineImagesRejection,
  jsonShapeProblem,
  LOCKED_REQUEST_TOO_LARGE_MESSAGE,
  lockedTurnFileRejection,
  MAX_LOCKED_REQUEST_BYTES,
} from "./uploads/limits";

/* The turn handler for locked threads.

   Every other reply in Whirl is generated server-side: a mutation schedules
   the turn and it runs on the deployment, outliving whatever tab asked for
   it. A locked thread can't work that way, and the reason is the feature
   itself — the conversation is stored sealed, so the only plaintext copy of
   it lives in the tab holding the key. There is nowhere for a scheduled
   action to read it from.

   So the tab drives: it opens its own transcript, POSTs it here, and reads
   the reply back down the same connection. Nothing is written to our tables
   in between; the tab seals the finished reply and stores that.

   What that buys and what it costs:
     + The plaintext exists in one process, for the length of one request,
       and is never persisted anywhere by us.
     + Only zero-retention models are allowed, so the provider doesn't keep
       it either.
     - Closing the tab kills the turn. The watchdog reaps the row like any
       other dead one and the user retries. That's the honest trade, and the
       setup modal says so before anyone commits to it.

   Access is checked at entry (the guarded httpAction plus turnPreflight)
   AND for the life of the turn: every request to the provider (each step
   and each SDK retry) asks the gate first, and the gate is re-read at each
   step boundary and every few seconds while text streams. The read is
   lockedThreads.turnStillAllowed (seat, thread still owned and locked,
   reply row still there). The first denial aborts the stream, settles the
   row with the access notice and tells the tab, the same way server-side
   turns end (inference/stream.ts, membership/accessGate.ts).

   No tools run here. Search, documents, images, integrations, memory and
   chat-history all write their results into our tables as plain text, which
   would put back exactly what the lock took out. A locked thread is a plain
   conversation, deliberately. */

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Cache-Control": "no-cache, no-transform",
  "Content-Type": "application/x-ndjson; charset=utf-8",
  Vary: "Origin",
} as const;

function withCors(response: Response) {
  for (const [key, value] of Object.entries(CORS_HEADERS)) {
    response.headers.set(key, value);
  }
  return response;
}

/** How often the turn tells the database it's still alive. Matches the
 *  server-driven path's beat, so the shared watchdog reaps both at one rate. */
const HEARTBEAT_INTERVAL_MS = 25_000;

/** How often a streaming turn re-reads access between step boundaries.
 *  Matches the server-driven path's poll. */
const ACCESS_POLL_INTERVAL_MS = 5_000;

/** The turn's ceiling. With no tool loop to run away, this only ever catches
 *  a provider that has stopped talking mid-reply. */
const TURN_TIMEOUT_MS = 5 * 60_000;

/** What a tab with no text to keep shows. */
const CUT_SHORT_MESSAGE = "FES AI couldn't finish this reply. Try again.";

/* ---- the wire protocol ---------------------------------------------- */

/* Newline-delimited JSON, one event per line. Plain enough to read in a
   network panel, and it survives a chunk boundary landing mid-object
   because the reader only parses on a newline. */
type TurnEvent =
  | { t: "delta"; v: string }
  | { t: "reasoning"; v: string }
  | { t: "done"; outputTokens: number; durationMs: number }
  | { t: "error"; message: string }
  /* This attempt is over somewhere else (the tab stopped or finished it, a
     retry replaced it, the watchdog reaped it). The tab writes nothing. */
  | { t: "settled" };

/** One event, as the line that carries it. */
function line(event: TurnEvent): string {
  return `${JSON.stringify(event)}\n`;
}

const encoder = new TextEncoder();

/** The same line for the open stream: a Response body takes the string, a
 *  stream controller takes the bytes. */
function chunk(event: TurnEvent): Uint8Array {
  return encoder.encode(line(event));
}

/** Model-facing history, as the tab opened it. Images ride inline as data
 *  URLs — a locked thread never uploads a file to our storage, so the bytes
 *  go straight from the tab to the provider and neither of us keeps them.
 *  (The chat model's `supportedUrls` override in billing.ts is what lets a
 *  data URL through untouched.) */
type WireMessage = {
  role: "user" | "assistant";
  content: string;
  images?: string[];
  /** Copied from a chat another person shared (messages.fromSharedChat). */
  fromSharedChat?: boolean;
};

/** The provider's messages. A user turn may be images with no text (a
 *  photo sent on its own); assistant turns are text only, and parseBody
 *  refuses images on one rather than drop them here. Another person's
 *  messages go as a quote (sharing/sharedHistory.ts). It is a user turn, and
 *  so is what follows it: two in a row are merged, as in any other chat. */
export function toModelMessages(messages: WireMessage[]): ModelMessage[] {
  const history: WireMessage[] = quoteCopiedMessages(withPraiseInPlainWords(messages), { answering: true });
  const turns: ModelMessage[] = [];
  for (const message of history) {
    if (message.role === "assistant") {
      turns.push({ role: "assistant", content: message.content });
      continue;
    }
    const content = userContent(message);
    const previous = turns.at(-1);
    if (previous?.role === "user") {
      previous.content = [...toContentParts(previous.content), ...toContentParts(content)];
    } else {
      turns.push({ role: "user", content });
    }
  }
  return turns;
}

function userContent({ content, images }: WireMessage): UserContent {
  if (!images || images.length === 0) return content;
  return [
    ...toContentParts(content),
    ...images.map((image) => ({ type: "image" as const, image })),
  ];
}

/* ---- reading the request --------------------------------------------- */

const TOO_LARGE = Symbol("too large");
const INVALID = Symbol("invalid");

/**
 * The request body as JSON, read with one copy: a declared Content-Length
 * over `limit` is refused unread; otherwise the chunks go into a single
 * buffer sized up front (the declared length, or `limit` for a chunked
 * body), counted as they arrive, then shape-checked (jsonShapeProblem: a
 * body of thousands of tiny objects is refused as too large, since parsing
 * it would allocate far past the action's memory), then decoded once and
 * parsed. No Blob, no second copy of the bytes. Memory budget: see
 * MAX_LOCKED_REQUEST_BYTES.
 */
export async function readJsonBounded(
  request: Request,
  limit: number,
): Promise<unknown | typeof TOO_LARGE | typeof INVALID> {
  const declared = request.headers.get("content-length");
  if (declared !== null && !(Number(declared) <= limit)) return TOO_LARGE;
  if (!request.body) return INVALID;
  const capacity = declared !== null ? Number(declared) : limit;
  let buffer: Uint8Array | null = new Uint8Array(capacity);
  let total = 0;
  const reader = request.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (total + value.byteLength > capacity) {
      await reader.cancel().catch(() => {});
      // More than declared is malformed; more than the cap is too large.
      return declared !== null && total + value.byteLength <= limit ? INVALID : TOO_LARGE;
    }
    buffer.set(value, total);
    total += value.byteLength;
  }
  if (jsonShapeProblem(buffer, total)) return TOO_LARGE;
  try {
    const text = new TextDecoder().decode(buffer.subarray(0, total));
    buffer = null; // the bytes can go before parsing allocates
    return JSON.parse(text) as unknown;
  } catch {
    return INVALID;
  }
}

/** A locked turn has to end on something to answer. */
export const LOCKED_EMPTY_PROMPT_MESSAGE = "Type a message or add a photo to send.";

/**
 * Why this turn has nothing to answer, or null. The last message must be
 * the user's, with text or with images (a photo sent on its own is a
 * prompt); anything else would run the model on no input, so it is refused
 * before any read, preflight or model call. Every tab ends a turn on the
 * user's prompt (blank rows are dropped before sending); the one shape that
 * doesn't is an older tab retrying a photo-only prompt whose photo it never
 * kept, which must not rerun without it.
 */
export function lockedPromptProblem(messages: readonly WireMessage[]): string | null {
  const last: unknown = messages[messages.length - 1];
  if (last === null || typeof last !== "object") return LOCKED_EMPTY_PROMPT_MESSAGE;
  const { role, content, images } = last as Partial<WireMessage>;
  if (role !== "user") return LOCKED_EMPTY_PROMPT_MESSAGE;
  const hasText = typeof content === "string" && content.trim().length > 0;
  // A non-array `images` is checked (and refused) by the image caps.
  const hasImages = images !== undefined && !(Array.isArray(images) && images.length === 0);
  return hasText || hasImages ? null : LOCKED_EMPTY_PROMPT_MESSAGE;
}

/* ---- the handler ----------------------------------------------------- */

function parseBody(raw: unknown) {
  const body = raw as {
    threadId?: string;
    assistantId?: string;
    model?: string;
    thinking?: boolean;
    messages?: WireMessage[];
    attemptId?: string;
  };
  if (
    typeof body?.threadId !== "string" ||
    typeof body?.assistantId !== "string" ||
    !Array.isArray(body?.messages) ||
    body.messages.length === 0 ||
    // Images only ever ride on a user turn: on any other role they would
    // never reach the model, so the request is refused, not answered
    // without the photo.
    body.messages.some(
      (message) => message?.images !== undefined && message?.role !== "user",
    ) ||
    // The mark is true or left out. Anything else under that name would be
    // dropped without a word.
    body.messages.some(
      (message) => message?.fromSharedChat !== undefined && message.fromSharedChat !== true,
    )
  ) {
    return null;
  }
  return {
    threadId: body.threadId as Id<"threads">,
    assistantId: body.assistantId as Id<"messages">,
    model: typeof body.model === "string" ? body.model : "Auto",
    thinking: body.thinking === true,
    messages: body.messages,
    // Sent by tabs that know their attempt (sendLockedMessage /
    // resetLockedTurn); older tabs omit it.
    attemptId: typeof body.attemptId === "string" ? body.attemptId : undefined,
  };
}

export const streamLockedTurn = httpAction(async (ctx, request) => {
  const identity = await ctx.auth.getUserIdentity();
  if (!identity) {
    return withCors(
      new Response(line({ t: "error", message: "You are not signed in." }), {
        status: 401,
      }),
    );
  }

  // Read with a cap, never whole: the declared length first, then counted
  // chunk by chunk, so an oversized body is refused before it is buffered
  // or parsed. Same NDJSON error line every tab already shows.
  const raw = await readJsonBounded(request, MAX_LOCKED_REQUEST_BYTES);
  if (raw === TOO_LARGE) {
    return withCors(new Response(line({ t: "error", message: LOCKED_REQUEST_TOO_LARGE_MESSAGE }), { status: 413 }));
  }
  const parsed = raw === INVALID ? null : parseBody(raw);
  if (!parsed) {
    return withCors(
      new Response(line({ t: "error", message: "The request is not valid." }), {
        status: 400,
      }),
    );
  }
  const promptProblem = lockedPromptProblem(parsed.messages);
  if (promptProblem) {
    return withCors(new Response(line({ t: "error", message: promptProblem }), { status: 400 }));
  }
  const {
    threadId,
    assistantId,
    model: wireModel,
    thinking,
    messages,
    attemptId: requestedAttempt,
  } = parsed;
  // Inline images have no upload route in front of them: the same caps the
  // tab checks (uploads/limits.ts), before anything is read or spent.
  const imageProblem = inlineImagesRejection(
    messages.flatMap((message): unknown[] =>
      message.images === undefined ? [] : Array.isArray(message.images) ? message.images : [message.images],
    ),
  );
  if (imageProblem) {
    return withCors(new Response(line({ t: "error", message: imageProblem }), { status: 413 }));
  }
  // Only text and images reach the model here; refuse anything else rather
  // than drop it.
  const fileProblem = lockedTurnFileRejection(messages);
  if (fileProblem) {
    return withCors(new Response(line({ t: "error", message: fileProblem }), { status: 400 }));
  }

  // Ownership, lock state and the assistant row are checked against the
  // database before a single token is spent — never against the request.
  let userName: string | undefined;
  let attemptId: string | null;
  let billingWorkspaceId: Id<"workspaces"> | undefined;
  try {
    ({ userName, attemptId, billingWorkspaceId } = await ctx.runQuery(internal.lockedThreads.turnPreflight, {
      userId: identity.subject,
      threadId,
      assistantId,
    }));
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "FES AI cannot find this chat.";
    return withCors(
      new Response(line({ t: "error", message }), { status: 403 }),
    );
  }

  // The request must name the row's current attempt: a row with an id
  // needs that id, a legacy row (no id) needs none. Otherwise it is a stale
  // tab (another tab retried this reply) and nothing runs or is written.
  if ((requestedAttempt ?? null) !== attemptId) {
    // A tab from before attempt ids knows no "settled" line, so it gets an
    // error it shows; its own seal is refused on this row, so the newer
    // attempt is untouched.
    const event: TurnEvent =
      requestedAttempt === undefined
        ? { t: "error", message: LOCKED_PAGE_OUT_OF_DATE }
        : { t: "settled" };
    return withCors(new Response(line(event), { status: 409 }));
  }

  // Smoke or fire gets our own words and no model, ahead of the key and plan
  // checks below. The tab seals them like any other reply.
  const emergency = fireReply(messages.at(-1)?.content ?? "");
  if (emergency) {
    const events: TurnEvent[] = [
      { t: "delta", v: emergency },
      { t: "done", outputTokens: 0, durationMs: 0 },
    ];
    return withCors(new Response(events.map(line).join(""), { status: 200 }));
  }

  // Anything that stops the turn before it starts settles the message row
  // too, so the thread never sits shimmering at a reply that will never come.
  const fail = async (message: string, status: number) => {
    // Conditional on this attempt still being live (failTurn).
    await ctx.runMutation(internal.lockedThreads.failTurn, {
      assistantId,
      message,
      attemptId,
    });
    return withCors(new Response(line({ t: "error", message }), { status }));
  };

  const openRouterKey = await resolveOpenRouterKey(ctx, identity.subject);
  if (!openRouterKey.ok) {
    return fail(modelKeySentinel(openRouterKey.problem), 412);
  }
  const openRouterApiKey = openRouterKey.apiKey;

  // Billing is optional (see createBillingClient): without it everyone
  // counts as paid and nothing is deducted.
  const customerId = identity.subject;
  const billing = createBillingClient();
  const billingTarget = workspaceBillingEnabled() && billingWorkspaceId
    ? workspaceBillingTarget(billingWorkspaceId)
    : null;
  const sharedBalance = openRouterKey.source === "deployment";
  if (billing && sharedBalance && !billingTarget) return fail(WORKSPACE_BILLING_UNAVAILABLE, 503);
  if (billingTarget && !(await retryTransient(() =>
    ctx.runQuery(internal.membership.turnAccess.stillAllowed, { userId: customerId, billingWorkspaceId }),
  ).catch(() => false))) return fail(ACCESS_ENDED_NOTICE, 403);
  const autumn = billingTarget ? billing : null;
  const billingCustomerId = billingTarget?.customerId ?? customerId;
  const [promotion, customer] = await Promise.all([
    autumn && sharedBalance ? ctx.runQuery(internal.admin.getActiveMultiplierInternal, {}) : null,
    autumn && sharedBalance ? readReplyBalanceCustomer(autumn, billingCustomerId) : null,
  ]);
  if (customer === undefined) return fail(REPLY_BALANCE_UNAVAILABLE, 503);
  const { isPaid, isPlatinum } = !autumn
    ? UNBILLED_PLAN_STATE
    : customer
      ? snapshotPlanState(customer)
      : await readPlanState({ autumn, customerId: billingCustomerId });
  if (!isPaid && capabilityGateOn("lockedChats")) {
    return fail(
      "A locked chat needs a paid plan. Upgrade to use it.",
      402,
    );
  }
  // The free tier (freeTier/policy.ts) runs one forced model under a daily
  // cap, and a locked chat runs the model the user picked. So the shared key
  // doesn't serve locked chats at all; their own key does.
  if (
    isFreeTierTurn({
      keySource: openRouterKey.source,
      billingOn: autumn !== null,
      isPaid,
    })
  ) {
    // Someone whose own key stopped working has one to fix, not one to add.
    const savedKey = await savedKeyProblem(ctx, identity.subject);
    return fail(modelKeySentinel(savedKey ?? "locked_no_key"), 402);
  }

  // The whole promise rests on the model not keeping what we hand it, so an
  // unconfirmed model is refused outright rather than quietly substituted.
  // The list comes from OpenRouter (convex/zeroRetention.ts), resolved
  // against whatever slug the tier currently routes to.
  const policy = await ctx.runQuery(
    internal.zeroRetention.clearedForLockedThreads,
    {},
  );
  const modelKey = resolveModelKey(wireModel);
  if (!isClearedForLockedThread(wireModel, policy)) {
    return fail(
      policy.known
        ? "This model cannot answer in a locked chat. Select a different model."
        : "FES AI cannot confirm this model's data retention. Try again in a moment.",
      403,
    );
  }

  const modelConfig = await ctx.runQuery(
    internal.models.streamModelConfigInternal,
    { modelKey, wireModel },
  );
  const modelOverride = modelConfig.custom ?? modelConfig.override;
  const modelSlug = modelOverride?.slug ?? MODEL_IDS[modelKey];
  const isCatalogModel = modelConfig.custom !== null;

  /* One gate for the rest of the turn. Entry checks alone would let a
     member removed mid-reply keep spending on a seat they no longer hold,
     and a producer whose reply the tab already stopped and saved keep
     running for nothing. The first "no" is final: onDenied aborts the
     stream (wired once the turn starts). Ended access settles the live row
     with the access notice; a settled attempt just stops. */
  let onTurnAccessEnded: () => void = () => {};
  let turnSettled = false;
  const access = createAccessGate(
    async () => {
      const state = await retryTransient(() =>
        ctx.runQuery(internal.lockedThreads.turnState, {
          userId: identity.subject,
          threadId,
          assistantId,
          attemptId,
          billingWorkspaceId,
        }),
      );
      if (state === "settled") turnSettled = true;
      return state === "ok";
    },
    { onDenied: () => onTurnAccessEnded() },
  );

  const language = createOpenRouterChatModel({
    apiKey: openRouterApiKey,
    modelKey,
    ...(modelOverride?.slug ? { overrideSlug: modelOverride.slug } : {}),
    // Every provider request (each step, each SDK retry) asks the gate.
    fetch: gatedFetch(access),
  });
  // Platinum's Fast tier is on the house here exactly as it is everywhere
  // else; catalog models carry their usual premium unless Platinum waives it.
  const unmetered = isUnmeteredPlatinumTurn({
    isPlatinum,
    modelKey,
    isCustomModel: isCatalogModel,
  });
  const markup = isCatalogModel ? customModelMarkupFor(isPlatinum) : 1;

  const replyBilling = createReplyBilling(ctx, billingCustomerId, {
    shared: sharedBalance, isPaid, unmetered, customer, workspaceId: billingTarget?.workspaceId,
    allowed: () => access.allowed(),
  });
  const balanceProblem = await replyBilling.reserve();
  if (balanceProblem) {
    return fail(balanceProblem.message, balanceProblem.status);
  }

  const meter = createTurnUsageMeter();
  const startedAt = Date.now();
  let produced = false;

  /* A TransformStream with the producer kicked off beside it, NOT a
     ReadableStream whose `start` does the work.

     The difference is the whole turn. An async `start` has to settle before
     the runtime treats the body as readable, so doing the generation inside
     it means nothing reaches the browser until the reply is already
     finished — which reads, from the other end, as a turn that hangs on
     "Thinking…" forever. Handing back `readable` immediately and writing to
     it from a floating promise is the shape that actually streams, and it's
     the one the persistent-text-streaming component uses for the same job. */
  const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
  let writer: WritableStreamDefaultWriter<Uint8Array> | null =
    writable.getWriter();

  /** Write one event, and stop writing for good once the far end is gone —
   *  a closed tab must not take the billing below down with it. */
  let onClientGone: () => void = () => {};
  const emit = async (event: TurnEvent) => {
    if (!writer) return;
    try {
      await writer.write(chunk(event));
    } catch {
      writer = null;
      // Nobody is left to seal what comes next: stop generating it.
      onClientGone();
    }
  };

  /* Breadcrumbs. A locked turn is driven from a tab and settles onto a row
     the server can't read, so when one goes wrong these lines are the only
     account of it there is. */
  const log = (event: string, extra?: Record<string, unknown>) =>
    console.log("locked_turn", { event, assistantId, model: modelSlug, ...extra });

  const runTurn = async () => {
    const abort = new AbortController();
    // Only once: in Convex a second abort ends the whole action.
    const cancelRequest = (reason?: unknown) => {
      if (!abort.signal.aborted) abort.abort(reason);
    };
    let accessEnded = false;
    let clientGone = false;
    onTurnAccessEnded = () => {
      accessEnded = true;
      log(turnSettled ? "turn_settled" : "access_ended");
      cancelRequest(new AccessEndedError());
    };
    onClientGone = () => {
      if (clientGone) return;
      clientGone = true;
      log("client_gone");
      cancelRequest();
    };
    if (access.denied) onTurnAccessEnded();
    const deadline = setTimeout(() => cancelRequest(), TURN_TIMEOUT_MS);
    const beat = setInterval(() => {
      // A provider that has gone quiet sends no parts to poll on, so the
      // beat re-reads access too.
      void access.allowed();
      void ctx
        .runMutation(internal.lockedThreads.beat, { assistantId })
        .catch(() => {});
    }, HEARTBEAT_INTERVAL_MS);
    let lastAccessPollAt = Date.now();
    /** The line that ends the turn. It goes out once the books are written. */
    let ending: TurnEvent | null = null;

    try {
      const result = untracedStreamText({
        model: language,
        system: buildLockedSystemPrompt(userName),
        messages: toModelMessages(messages),
        abortSignal: abort.signal,
        providerOptions: {
          openrouter: {
            /* The guarantee itself, enforced where the routing happens:
               OpenRouter uses only endpoints that do not retain prompts, and
               fails the request rather than falling back to one that does.
               The allowlist above stops a user picking a model this would
               reject; this line is what makes the promise true. */
            provider: { zdr: true },
            // Ask OpenRouter to price the response so the usage pool is
            // deducted by what this actually cost.
            usage: { include: true },
            ...(thinking && (modelOverride?.capabilities.reasoning ?? true)
              ? { reasoning: { enabled: true, effort: "medium" } }
              : reasoningOffOptionsFor(modelKey, modelOverride)),
          },
        },
      });

      log("stream_opened", { thinking });
      const plainDashes = createPlainDashes();
      // Whether the model quit before saying its answer was done.
      let cutShort = false;
      const said = messages.flatMap(({ role, content }) => (role === "user" ? [content] : []));
      const replyGuard = createFireGuard(said);
      const thoughtGuard = createFireGuard(said, { silent: true });
      /** Sends what a guard still holds, when no more of that text comes for now. */
      const emitWaiting = async (t: "delta" | "reasoning", v: string) => {
        if (v) await emit({ t, v });
      };
      for await (const part of result.fullStream) {
        if (accessEnded) throw new AccessEndedError();
        if (Date.now() - lastAccessPollAt >= ACCESS_POLL_INTERVAL_MS) {
          lastAccessPollAt = Date.now();
          void access.allowed();
        }
        switch (part.type) {
          case "finish-step":
            // The only place a per-request price is ever visible.
            meter.recordStep(part);
            cutShort = endedCutShort(part);
            // Step boundary: re-read access before anything else goes out.
            lastAccessPollAt = Date.now();
            if (!(await access.allowed())) throw new AccessEndedError();
            break;
          case "reasoning-delta":
            // Goes out even when the guard holds it all back: the tab gives up
            // on a turn it hasn't heard from in a while.
            if (thinking) await emit({ t: "reasoning", v: thoughtGuard.push(part.text) });
            break;
          case "reasoning-end":
            await emitWaiting("reasoning", thoughtGuard.end());
            break;
          case "text-delta":
            produced = true;
            await emit({ t: "delta", v: replyGuard.push(plainDashes(part.text)) });
            break;
          case "error":
            throw providerStreamError(part.error);
          case "abort":
            // Silent until the turn's time limit.
            cutShort = true;
            break;
          default:
            break;
        }
      }

      if (accessEnded || access.denied) throw new AccessEndedError();
      await emitWaiting("reasoning", thoughtGuard.end());
      await emitWaiting("delta", replyGuard.end());
      // Half an answer isn't a finished one, and neither is an empty one.
      if (cutShort || !produced) throw new ReplyCutShortError();
      log("stream_finished", {
        produced,
        durationMs: Date.now() - startedAt,
        steps: meter.snapshot().steps,
      });
      ending = {
        t: "done",
        outputTokens: meter.snapshot().outputTokens,
        durationMs: Date.now() - startedAt,
      };
    } catch (error) {
      if (clientGone) return;
      if (turnSettled) {
        // The tab stopped or finished this reply (and saved it), the
        // watchdog reaped it, or a retry replaced it. Nothing to write; a
        // tab still reading is told so it writes nothing either (a plain
        // close would read as a finished reply and seal over the newer one).
        ending = { t: "settled" };
        return;
      }
      if (accessEnded || access.denied || error instanceof AccessEndedError) {
        // The seat or the thread went mid-turn. Settle the row here: the
        // tab's own seal is a guarded write and is refused now, so without
        // this the reply would sit shimmering until the watchdog. failTurn
        // writes only onto this same live attempt in a still-locked chat.
        // Then tell the tab, which stops on the error line.
        await ctx
          .runMutation(internal.lockedThreads.failTurn, {
            assistantId,
            message: ACCESS_ENDED_NOTICE,
            attemptId,
          })
          .catch(() => {});
        ending = { t: "error", message: ACCESS_ENDED_NOTICE };
        return;
      }
      console.error("locked_turn_failed", {
        assistantId,
        model: modelSlug,
        aborted: abort.signal.aborted,
        produced,
        durationMs: Date.now() - startedAt,
        ...errorForLog(error, { isPrivate: true }),
      });
      const keyProblem = await rejectedKeyProblem(ctx, {
        error,
        userId: identity.subject,
        key: openRouterKey,
      });
      // Text that already streamed is text the tab has already painted, so
      // this is a note rather than a wipe: the tab keeps what it has and
      // seals it as a reply that was cut short.
      ending = {
        t: "error",
        message: keyProblem
          ? modelKeySentinel(keyProblem)
          : abort.signal.aborted
            ? "This reply took too much time. FES AI stopped it."
            : error instanceof ReplyCutShortError
              ? CUT_SHORT_MESSAGE
              : error instanceof Error
                ? error.message
                : "The model stopped.",
      };
    } finally {
      clearTimeout(deadline);
      clearInterval(beat);

      // Billing is not best-effort and doesn't wait on the tab coming back:
      // whatever the provider charged us for goes on the books, even if the
      // user closed the window mid-sentence. It is written before the line
      // that ends the turn, because the tab hangs up at that line and the
      // runtime ends this function with the response.
      const usage = meter.snapshot();
      const cost = unmetered ? 0 : usage.costUsd * markup;
      const charge =
        cost > 0
          ? await replyBilling.book({
              // One key per run: a retry, an edit or a repeated request is
              // another answer paid for. The ledger keeps the key and resends
              // the charge under it.
              idempotencyKey: `${assistantId}:locked:${crypto.randomUUID()}:ai`,
              feature: AI_COST_FEATURE_ID,
              amount: cost * (promotion?.multiplier ?? 1),
              source: "locked_turn",
              assistantId,
              assistantAttempt: { kind: "locked", id: attemptId },
              messageCost: cost,
            })
          : null;
      await replyBilling.release();
      if (usage.steps > 0) {
        await ctx
          .runMutation(internal.lockedThreads.recordTurnCost, {
            assistantId,
            attemptId,
            personalUsageSource: sharedBalance ? undefined : "key",
            usageCost: cost,
            inputTokens: usage.inputTokens,
            outputTokens: usage.outputTokens,
            totalTokens: usage.inputTokens + usage.outputTokens,
          })
          .catch((error: unknown) => {
            // The charge is safe in the ledger, and the tab still has to hear
            // that the turn is over.
            console.error("locked_turn_cost_not_recorded", {
              assistantId,
              error: error instanceof Error ? error.message : String(error),
            });
          });
      }
      if (!unmetered && produced && usage.costUsd <= 0) {
        // A turn that generated text and reported no cost is the shape of
        // the bug the ledger exists to catch. Never silent.
        console.warn("locked_turn_billed_nothing", {
          assistantId,
          customerId,
          model: modelSlug,
          steps: usage.steps,
        });
      }

      if (ending) await emit(ending);

      // Sent after that line, so no tab waits on Autumn. If the function ends
      // first, the ledger's sweeper sends the charge.
      if (charge) await sendCharge(ctx, charge);

      if (writer) {
        try {
          await writer.close();
        } catch {
          // The far end went away first; nothing left to close.
        }
        writer = null;
      }
    }
  };

  // Deliberately not awaited: the response has to go back now so the browser
  // can start reading it.
  void runTurn();

  return withCors(new Response(readable, { status: 200 }));
});

export const streamLockedTurnOptions = publicHttpAction(async () =>
  withCors(new Response(null, { status: 204 })),
);
