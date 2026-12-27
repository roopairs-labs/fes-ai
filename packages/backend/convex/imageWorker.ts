import { type ObjectType, v } from "convex/values";

import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { internalAction, internalMutation, internalQuery, type QueryCtx } from "./_generated/server";
import { AI_COST_FEATURE_ID, IMAGE_COST_MARKUP } from "./inference/billing";
import { callOpenRouterImageGeneration } from "./inference/image";
import { retryTransient } from "./inference/transient";
import { errorForLog } from "./inference/turnErrors";
import { turnTelemetry } from "./inference/turnTelemetry";
import { accessGateFor } from "./membership/accessGate";
import { ACCESS_ENDED_NOTICE } from "./membership/guard";
import { chargeUsage } from "./usageLedger";
import { storeServerFileFromAction } from "./uploads/ownership";
import {
  modelKeyProblemMessage,
  resolveOpenRouterKey,
} from "./modelKeys/resolve";
import type { MessagePhase } from "./validators";

/** Time limit on the provider request. OpenAI's image guide says a complex
 *  prompt can take up to 2 minutes. */
const PAINT_TIMEOUT_MS = 5 * 60 * 1000;

/** How often checkPaint looks at a paint that is still running. */
export const PAINT_CHECK_MS = 60 * 1000;

/** Tries at saving a finished picture. Convex gives up on a save that keeps
 *  colliding with other changes to its message: the reply as it is written, a
 *  cost, or more pictures. */
const SAVE_ATTEMPTS = 6;

const paintArgs = {
  assistantId: v.id("messages"),
  threadId: v.id("threads"),
  userId: v.string(),
  callIdx: v.number(),
  streamId: v.string(),
  billingKey: v.string(),
  // Only on a paint queued before cards had numbers.
  prompt: v.optional(v.string()),
};
type PaintArgs = ObjectType<typeof paintArgs>;

/** What a paint finds its card by: its number, or its prompt if it was queued
 *  before cards had numbers. A call that failed before its paint has neither. */
export const cardKeyArgs = {
  callIdx: v.optional(v.number()),
  prompt: v.optional(v.string()),
};
type CardKey = ObjectType<typeof cardKeyArgs>;

const cardKey = ({ callIdx, prompt }: PaintArgs): CardKey => (prompt === undefined ? { callIdx } : { prompt });

export function isWaitingCard(phase: MessagePhase, { callIdx, prompt }: CardKey): boolean {
  if (phase.kind !== "image" || !phase.pending || phase.callIdx !== callIdx) return false;
  return callIdx !== undefined || phase.prompt === prompt;
}

/** What to paint, off the card that waits for it. Null once the reply has moved
 *  on: it was stopped, retried or deleted, or the chat was locked. */
async function readRequest(ctx: QueryCtx, args: PaintArgs) {
  const message = await ctx.db.get(args.assistantId);
  if (!message || message.streamId !== args.streamId) return null;
  const card = message.phases?.findLast((phase) => isWaitingCard(phase, cardKey(args)));
  if (card?.kind !== "image" || card.prompt === undefined) return null;
  const thread = await ctx.db.get(message.threadId);
  return { prompt: card.prompt, incognito: thread?.incognito === true };
}

export const paintRequest = internalQuery({ args: paintArgs, handler: readRequest });

/**
 * Background painter for the generateImage chat tool. Scheduled by
 * beginImageGeneration the moment whirl calls the tool, so the reply stream
 * never waits on the provider — slow paints used to hold the tool call open
 * long enough to time the whole turn out. Runs the generation, stores the
 * bytes, lands the public URLs on the message's pending `image` phase (which
 * the chat renders reactively as an inline picture card), bills the usage
 * pool, and records analytics. Failures finalize the phase with an error so
 * the card never shimmers forever; checkPaint covers a paint that dies.
 */
export const paintImage = internalAction({
  args: paintArgs,
  handler: async (ctx, args): Promise<void> => {
    const startedAt = Date.now();
    const request = await ctx.runQuery(internal.imageWorker.paintRequest, args);
    if (!request) return;
    const { captureServerEvent } = turnTelemetry(request.incognito);
    const settle = async (result: {
      count?: number;
      images?: string[];
      storageIds?: Id<"_storage">[];
      ok: boolean;
      error?: string;
      costDollars?: number;
      model?: string;
    }) => {
      const save = {
        assistantId: args.assistantId,
        ...cardKey(args),
        ...(result.count !== undefined ? { count: result.count } : {}),
        ...(result.images !== undefined ? { images: result.images } : {}),
        // Attached only if the paint lands on the message (uploads/ownership.ts).
        ...(result.storageIds?.length ? { storageIds: result.storageIds, ownerUserId: args.userId } : {}),
        ok: result.ok,
        ...(result.error ? { error: result.error } : {}),
        expectedStreamId: args.streamId,
      };
      await retryTransient(() => ctx.runMutation(internal.inference.finalizeLastPendingImage, save), {
        attempts: SAVE_ATTEMPTS,
        // Random, so pictures that finish together don't try again together.
        delayMs: 150 + Math.random() * 350,
      });
      await captureServerEvent({
        event: "image_generated",
        distinctId: args.userId,
        properties: {
          thread_id: args.threadId,
          via: "tool",
          background: true,
          ok: result.ok,
          image_count: result.count ?? 0,
          provider_cost: result.costDollars,
          duration_ms: Date.now() - startedAt,
          call_idx: args.callIdx,
          image_model: result.model,
          // Convex logs expire fast; the failure reason rides along here so
          // there's a durable record of WHY a paint died.
          ...(result.error ? { error: result.error } : {}),
        },
      });
    };

    const openRouterKey = await resolveOpenRouterKey(ctx, args.userId);
    if (!openRouterKey.ok) {
      await settle({
        ok: false,
        error: modelKeyProblemMessage(openRouterKey.problem),
      });
      return;
    }
    const openRouterApiKey = openRouterKey.apiKey;

    try {
      // The generateImage tool paints with whatever serves the Image tier —
      // the admin override when one is set, gpt-image-2 otherwise.
      const tierOverride = await ctx.runQuery(
        internal.models.tierOverrideInternal,
        { modelKey: "Image" },
      );
      // Scheduled from the chat tool, so it can run after the seat is gone.
      // Re-read access right before the paid request leaves.
      if (!(await accessGateFor(ctx, args.userId).allowed())) {
        await settle({ ok: false, error: ACCESS_ENDED_NOTICE });
        return;
      }
      const result = await callOpenRouterImageGeneration({
        apiKey: openRouterApiKey,
        prompt: request.prompt,
        inputReferences: [],
        abortSignal: AbortSignal.timeout(PAINT_TIMEOUT_MS),
        ...(tierOverride ? { model: tierOverride.slug } : {}),
      });

      const images: string[] = [];
      const storageIds: Id<"_storage">[] = [];
      for (const image of result.images) {
        // Owned by the person whose turn painted it, stored together with
        // its pending row before its URL exists. Not attached until it lands;
        // a dropped paint gets swept.
        const storageId = await storeServerFileFromAction(ctx, args.userId, image.blob);
        storageIds.push(storageId);
        const url = await ctx.storage.getUrl(storageId);
        if (!url) {
          throw new Error("stored image has no URL");
        }
        images.push(url);
      }

      await settle({
        count: images.length,
        images,
        storageIds,
        ok: true,
        model: result.model,
        ...(typeof result.cost === "number"
          ? { costDollars: result.cost }
          : {}),
      });

      // Bill the marked-up provider cost against the usage pool, plan-first
      // then overflow — the same shape the in-stream tools use. Through the
      // ledger, so a billing hiccup postpones the charge instead of losing it
      // while the picture stays on screen either way.
      if (typeof result.cost === "number" && result.cost > 0) {
        const billedCost = result.cost * IMAGE_COST_MARKUP;
        const multiplierEvent = await ctx.runQuery(
          internal.admin.getActiveMultiplierInternal,
          {},
        );
        await chargeUsage(ctx, {
          customerId: args.userId,
          idempotencyKey: args.billingKey,
          feature: AI_COST_FEATURE_ID,
          amount: billedCost * (multiplierEvent?.multiplier ?? 1),
          source: "image_tool",
          assistantId: args.assistantId,
          messageCost: billedCost,
        });
      }
    } catch (error) {
      console.error(
        `paintImage failed (assistant ${args.assistantId}, call ${args.callIdx}, ${
          Date.now() - startedAt
        }ms):`,
        errorForLog(error, { isPrivate: request.incognito }),
      );
      await settle({
        ok: false,
        error:
          error instanceof Error ? error.message : "image generation failed",
      });
    }
  },
});

/**
 * Convex runs an action at most once, so a paint that dies never reports back.
 * Scheduled beside each paint, this looks in every minute until the job is
 * over, and fails the card if it is still waiting then.
 */
export const checkPaint = internalMutation({
  args: { job: v.id("_scheduled_functions") },
  handler: async (ctx, { job }): Promise<null> => {
    const paint = await ctx.db.system.get(job);
    if (!paint || paint.state.kind === "success") return null;
    if (paint.state.kind === "pending" || paint.state.kind === "inProgress") {
      await ctx.scheduler.runAfter(PAINT_CHECK_MS, internal.imageWorker.checkPaint, { job });
      return null;
    }
    const args = paint.args[0] as PaintArgs;
    if (!(await readRequest(ctx, args))) return null;
    const { assistantId, streamId } = args;
    await ctx.runMutation(internal.inference.finalizeLastPendingImage, {
      assistantId,
      ...cardKey(args),
      ok: false,
      error: "the image never finished",
      expectedStreamId: streamId,
    });
    console.warn("image_paint_recovered", { assistantId, state: paint.state.kind });
    return null;
  },
});
