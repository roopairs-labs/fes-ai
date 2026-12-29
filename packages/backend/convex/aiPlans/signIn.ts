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
import { MIN_POLL_INTERVAL_MS, planName, type PlanProvider } from "./providers";
import { findConnection, findSignIn } from "./rows";
import { canConnect, isPlanOn, providerFor } from "./switches";
import {
  aiPlanProvider,
  ownerFields,
  sealedTokensFields,
  signInFailure,
  type AiPlanProvider,
  type PlanOwner,
  type SealedTokens,
  type SignInFailure,
} from "./tables";
import { seal, sealTokens, unseal } from "./vault";

/* Signing in with a code: the person types it on the provider's page while the
   server asks the provider whether they have. The browser only reads the row,
   so closing Settings changes nothing, and deleting the row ends it. */

function requireProvider(provider: AiPlanProvider): PlanProvider {
  const plan = canConnect(provider) ? providerFor(provider) : null;
  if (!plan) throw new ConvexError(`Connecting a ${planName(provider)} plan is turned off for now.`);
  return plan;
}

export const connect = action({
  args: { provider: aiPlanProvider },
  handler: async (ctx, { provider }): Promise<null> => {
    const userId = await requireUserId(ctx);
    const plan = requireProvider(provider);
    const taken: boolean = await ctx.runMutation(internal.modelKeys.quota.take, { userId });
    if (!taken) throw new ConvexError("Too many tries. Please wait a minute.");

    const code = await plan.startSignIn();
    if (!code || !isWebPage(code.verificationUrl)) {
      throw new ConvexError(`Couldn't reach ${planName(provider)}. Try again in a moment.`);
    }
    const { deviceCode, ...shown } = code;
    const deviceCodeCipher = await seal({ userId, provider }, "device", deviceCode);
    await ctx.runMutation(internal.aiPlans.signIn.begin, { userId, provider, deviceCodeCipher, ...shown });
    return null;
  },
});

const isWebPage = (address: string) =>
  URL.canParse(address) && new URL(address).protocol === "https:";

/** Also puts away how the last sign-in failed. */
export const cancel = mutation({
  args: { provider: aiPlanProvider },
  handler: async (ctx, { provider }): Promise<null> => {
    const row = await findSignIn(ctx, { userId: await requireUserId(ctx), provider });
    if (row) await ctx.db.delete(row._id);
    return null;
  },
});

/** Starts waiting for the person. A newer sign-in takes the place of an older
 *  one, whose polls then find nothing. */
export const begin = internalMutation({
  args: {
    ...ownerFields,
    deviceCodeCipher: v.string(),
    userCode: v.string(),
    verificationUrl: v.string(),
    intervalMs: v.number(),
    expiresAt: v.number(),
  },
  handler: async (ctx, { userId, provider, expiresAt, ...code }): Promise<null> => {
    await assertStillAllowed(ctx, userId);
    const owner = { userId, provider };
    const connection = await findConnection(ctx, owner);
    if (connection?.state.kind === "connected") {
      throw new ConvexError(`Your ${planName(provider)} plan is already connected.`);
    }
    const last = await findSignIn(ctx, owner);
    if (last) await ctx.db.delete(last._id);
    const id = await ctx.db.insert("aiPlanSignIns", {
      ...owner,
      state: { kind: "waiting", ...code },
      expiresAt,
    });
    await ctx.scheduler.runAfter(code.intervalMs, internal.aiPlans.signIn.poll, { id });
    return null;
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
        const saved: boolean = await ctx.runMutation(internal.aiPlans.signIn.finish, { id, label, ...sealed });
        /* Cancelled in the meantime, or their seat ended. */
        if (!saved) await plan.revoke?.(tokens.refreshToken ?? tokens.accessToken);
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
    if (!canConnect(provider)) {
      await setFailed(ctx, id, "unavailable");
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

/** Turns an approved sign-in into the person's connection. False when it was
 *  cancelled, replaced or switched off, or they no longer have access. */
export const finish = internalMutation({
  args: {
    id: v.id("aiPlanSignIns"),
    label: v.optional(v.string()),
    ...sealedTokensFields,
  },
  handler: async (ctx, { id, label, ...tokens }): Promise<boolean> => {
    const row = await ctx.db.get(id);
    if (row?.state.kind !== "waiting") return false;
    const { userId, provider } = row;
    if (!isPlanOn(provider) || !(await isStillAllowed(ctx, userId))) {
      await ctx.db.delete(id);
      return false;
    }
    await ctx.db.delete(id);
    const fields = {
      userId,
      provider,
      label,
      state: { kind: "connected" as const, ...tokens },
      createdAt: Date.now(),
    };
    const existing = await findConnection(ctx, row);
    if (existing) await ctx.db.replace(existing._id, fields);
    else await ctx.db.insert("aiPlanConnections", fields);
    return true;
  },
});
