import { ConvexError, v } from "convex/values";

import { internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import {
  internalAction,
  internalMutation,
  type MutationCtx,
} from "../_generated/server";
import {
  action,
  assertStillAllowed,
  isStillAllowed,
  mutation,
  requireUserId,
} from "../membership/guard";
import { hasAgreed, requireCurrentWording, saveAgreement } from "./agreements";
import { workspaceAllows, WORKSPACE_OFF_MESSAGE } from "./controls";
import { MIN_POLL_INTERVAL_MS, planName, type PlanProvider } from "./providers";
import { queueRevoke } from "./revoke";
import { findConnection, findSignIn, removeConnection } from "./rows";
import { canConnect, providerFor } from "./switches";
import {
  aiPlanProvider,
  ownerFields,
  sealedTokensFields,
  signInFailure,
  type PlanOwner,
  type SealedTokens,
  type SignInFailure,
} from "./tables";
import { seal, sealTokens, unseal } from "./vault";

/* Signing in with a code: the person types it on the provider's page while the
   server asks the provider whether they have. The browser only reads the row,
   so closing Settings changes nothing, and deleting the row ends it. */

function requireProvider(owner: PlanOwner): PlanProvider {
  const plan = canConnect(owner) ? providerFor(owner.provider) : null;
  if (!plan) throw new ConvexError(`Connecting a ${planName(owner.provider)} plan is turned off for now.`);
  return plan;
}

/** `wording` is the version of the notice the person agreed to (notice.ts).
 *  Returns the sign-in it started, for `cancel`, or null if one that was
 *  started later is already waiting. */
export const connect = action({
  args: { provider: aiPlanProvider, wording: v.string() },
  handler: async (ctx, { provider, wording }): Promise<Id<"aiPlanSignIns"> | null> => {
    const startedAt = Date.now();
    const userId = await requireUserId(ctx);
    const plan = requireProvider({ userId, provider });
    requireCurrentWording({ userId, provider }, wording);
    const allowed: boolean = await ctx.runQuery(internal.aiPlans.controls.allowedByWorkspace, { userId });
    if (!allowed) throw new ConvexError(WORKSPACE_OFF_MESSAGE);
    const taken: boolean = await ctx.runMutation(internal.modelKeys.quota.take, { userId });
    if (!taken) throw new ConvexError("Too many tries. Please wait a minute.");

    const code = await plan.startSignIn();
    if (!code || !isWebPage(code.verificationUrl)) {
      throw new ConvexError(`Couldn't reach ${planName(provider)}. Try again in a moment.`);
    }
    const { deviceCode, ...shown } = code;
    const deviceCodeCipher = await seal({ userId, provider }, "device", deviceCode);
    return await ctx.runMutation(internal.aiPlans.signIn.begin, {
      userId,
      provider,
      wording,
      startedAt,
      deviceCodeCipher,
      ...shown,
    });
  },
});

const isWebPage = (address: string) =>
  URL.canParse(address) && new URL(address).protocol === "https:";

/** Also puts away how the last sign-in failed. With an `id` it only ends that
 *  sign-in, and leaves one that has taken its place alone. */
export const cancel = mutation({
  args: { provider: aiPlanProvider, id: v.optional(v.id("aiPlanSignIns")) },
  handler: async (ctx, { provider, id }): Promise<null> => {
    const row = await findSignIn(ctx, { userId: await requireUserId(ctx), provider });
    if (row && (id === undefined || row._id === id)) await ctx.db.delete(row._id);
    return null;
  },
});

/** Starts waiting for the person. A newer sign-in takes the place of an older
 *  one, whose polls then find nothing. One that took so long to start that
 *  another came in meanwhile doesn't. */
export const begin = internalMutation({
  args: {
    ...ownerFields,
    wording: v.string(),
    startedAt: v.number(),
    deviceCodeCipher: v.string(),
    userCode: v.string(),
    verificationUrl: v.string(),
    intervalMs: v.number(),
    expiresAt: v.number(),
  },
  handler: async (ctx, { userId, provider, wording, startedAt, expiresAt, ...code }): Promise<Id<"aiPlanSignIns"> | null> => {
    await assertStillAllowed(ctx, userId);
    if (!(await workspaceAllows(ctx, userId))) throw new ConvexError(WORKSPACE_OFF_MESSAGE);
    const owner = { userId, provider };
    await saveAgreement(ctx, owner, wording);
    const connection = await findConnection(ctx, owner);
    if (connection?.state.kind === "connected") {
      throw new ConvexError(`Your ${planName(provider)} plan is already connected.`);
    }
    const last = await findSignIn(ctx, owner);
    if (last?.state.kind === "waiting" && last._creationTime > startedAt && last.expiresAt > Date.now()) return null;
    if (last) await ctx.db.delete(last._id);
    const id = await ctx.db.insert("aiPlanSignIns", {
      ...owner,
      state: { kind: "waiting", ...code },
      expiresAt,
    });
    await ctx.scheduler.runAfter(code.intervalMs, internal.aiPlans.signIn.poll, { id });
    return id;
  },
});

type Poll = PlanOwner & { deviceCodeCipher: string };

export const poll = internalAction({
  args: { id: v.id("aiPlanSignIns") },
  handler: async (ctx, { id }): Promise<null> => {
    const waiting: Poll | null = await ctx.runMutation(internal.aiPlans.signIn.startPoll, { id });
    const plan = waiting && providerFor(waiting.provider);
    if (!plan) return null;
    const { deviceCodeCipher, ...owner } = waiting;
    const deviceCode = await unseal(owner, "device", deviceCodeCipher).catch(() => null);
    if (deviceCode === null) {
      await ctx.runMutation(internal.aiPlans.signIn.fail, { id, reason: "unavailable" });
      return null;
    }

    const answer = await plan.pollSignIn(deviceCode);
    switch (answer.kind) {
      case "waiting":
      case "no_answer":
        return null;
      case "slow_down":
        await ctx.runMutation(internal.aiPlans.signIn.slowDown, { id });
        return null;
      case "denied":
      case "expired":
        await ctx.runMutation(internal.aiPlans.signIn.fail, { id, reason: answer.kind });
        return null;
      case "approved": {
        const { tokens, label } = answer;
        const sealed: SealedTokens = await sealTokens(owner, tokens);
        await ctx.runMutation(internal.aiPlans.signIn.finish, { id, ...owner, label, ...sealed });
        return null;
      }
    }
  },
});

/** Schedules the next poll before this one asks, so that one that dies doesn't
 *  end the sign-in. Null when there is nothing left to ask. */
export const startPoll = internalMutation({
  args: { id: v.id("aiPlanSignIns") },
  handler: async (ctx, { id }): Promise<Poll | null> => {
    const row = await ctx.db.get(id);
    if (row?.state.kind !== "waiting") return null;
    const { userId, provider, state } = row;
    if (!canConnect(row)) {
      await setFailed(ctx, id, "unavailable");
      return null;
    }
    /* The page says why, so there is no failure to show. */
    if (!(await workspaceAllows(ctx, userId))) {
      await ctx.db.delete(id);
      return null;
    }
    if (Date.now() >= row.expiresAt) {
      await setFailed(ctx, id, "expired");
      return null;
    }
    await ctx.scheduler.runAfter(state.intervalMs, internal.aiPlans.signIn.poll, { id });
    return { userId, provider, deviceCodeCipher: state.deviceCodeCipher };
  },
});

export const slowDown = internalMutation({
  args: { id: v.id("aiPlanSignIns") },
  handler: async (ctx, { id }): Promise<null> => {
    const row = await ctx.db.get(id);
    if (row?.state.kind !== "waiting") return null;
    const intervalMs = row.state.intervalMs + MIN_POLL_INTERVAL_MS;
    await ctx.db.patch(id, { state: { ...row.state, intervalMs } });
    return null;
  },
});

/** How long someone who comes back can still read why it failed. */
const FAILURE_SHOWN_MS = 60 * 60_000;

async function setFailed(ctx: MutationCtx, id: Id<"aiPlanSignIns">, reason: SignInFailure) {
  await ctx.db.patch(id, {
    state: { kind: "failed", reason },
    expiresAt: Date.now() + FAILURE_SHOWN_MS,
  });
}

export const fail = internalMutation({
  args: { id: v.id("aiPlanSignIns"), reason: signInFailure },
  handler: async (ctx, { id, reason }): Promise<null> => {
    const row = await ctx.db.get(id);
    if (row?.state.kind === "waiting") await setFailed(ctx, id, reason);
    return null;
  },
});

/** Turns an approved sign-in into the person's connection. If it was cancelled,
 *  replaced or switched off, they no longer have access, their workspace stopped
 *  allowing it, or the notice has changed since they agreed to it, the provider
 *  is asked to revoke it instead. */
export const finish = internalMutation({
  args: {
    id: v.id("aiPlanSignIns"),
    ...ownerFields,
    label: v.optional(v.string()),
    ...sealedTokensFields,
  },
  handler: async (ctx, { id, userId, provider, label, ...tokens }): Promise<null> => {
    const owner = { userId, provider };
    const row = await ctx.db.get(id);
    const isWaiting = row?.state.kind === "waiting";
    if (isWaiting) await ctx.db.delete(id);
    const isWanted =
      isWaiting &&
      canConnect(owner) &&
      (await isStillAllowed(ctx, userId)) &&
      (await workspaceAllows(ctx, userId)) &&
      (await hasAgreed(ctx, owner));
    if (!isWanted) {
      await queueRevoke(ctx, owner, tokens);
      return null;
    }
    /* A new row for every sign-in, so a refresh that started under the last
       one can't write into this one. */
    const last = await findConnection(ctx, owner);
    if (last) await removeConnection(ctx, last);
    await ctx.db.insert("aiPlanConnections", {
      ...owner,
      label,
      state: { kind: "connected", ...tokens },
      createdAt: Date.now(),
    });
    if (providerFor(provider)?.listModels) {
      await ctx.scheduler.runAfter(0, internal.aiPlans.models.refresh, owner);
    }
    return null;
  },
});
