import { v } from "convex/values";

import { internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { internalMutation, type ActionCtx } from "../_generated/server";
import type { ConnectionInUse } from "./connections";
import { PlanError } from "./problems";
import { REFRESH_TIMEOUT_MS } from "./providers";
import { queueRevoke } from "./revoke";
import { providerFor } from "./switches";
import { ownerFields, sealedTokensFields, type PlanOwner } from "./tables";
import { sealTokens, unseal } from "./vault";

/* A refresh token usually works once, so two replies refreshing at the same
   time would sign the person out. Whoever takes the lease asks the provider,
   and everyone else waits for the row to change. */

/** Refresh this long before a token expires, so it lasts through a request. */
const EARLY_MS = 60_000;
/** Longer than a refresh can take, so a lease only runs out if its holder died. */
const LEASE_MS = REFRESH_TIMEOUT_MS + 20_000;
/** After a try without an answer, nobody asks again for this long. */
const REST_MS = 5_000;
const LOOK_AGAIN_MS = 250;
const GIVE_UP_MS = LEASE_MS + REFRESH_TIMEOUT_MS;

type Connection = Exclude<ConnectionInUse, { problem: unknown }>;

/** A token, and the connection it belongs to. */
export type UsableToken = { id: Id<"aiPlanConnections">; token: string };

/** A token that works for the next request, refreshed first if it's about to
 *  expire or is the one the provider just `refused`. Takes one new token at
 *  most. With an `id` it's that connection's or none, also when the person has
 *  signed in again since. Throws a PlanError when there is none. */
export async function usableToken(
  ctx: ActionCtx,
  owner: PlanOwner,
  { id, refused }: { id?: Id<"aiPlanConnections">; refused?: string } = {},
): Promise<UsableToken> {
  const { userId, provider } = owner;
  const giveUpAt = Date.now() + GIVE_UP_MS;
  let seen: string | undefined;
  while (Date.now() < giveUpAt) {
    const row: ConnectionInUse = await ctx.runQuery(internal.aiPlans.connections.inUse, { userId, provider });
    if ("problem" in row) throw new PlanError(provider, row.problem);
    if (id !== undefined && row.id !== id) throw new PlanError(provider, "reconnected");
    seen ??= row.accessTokenCipher;
    /* A token that came in just now is used however short it lasts. */
    const isNew = row.accessTokenCipher !== seen;
    const left = row.expiresAt - Date.now();
    if (left > (row.refreshTokenCipher && !isNew ? EARLY_MS : 0)) {
      const token = await read(ctx, owner, row);
      if (token !== refused) return { id: row.id, token };
    }
    if (isNew) break;

    switch (await refresh(ctx, owner, row)) {
      case "look_again":
        break;
      case "busy":
        await new Promise((resolve) => setTimeout(resolve, LOOK_AGAIN_MS));
        break;
      case "no_answer":
        if (row.expiresAt > Date.now() && refused === undefined) {
          return { id: row.id, token: await read(ctx, owner, row) };
        }
        throw new PlanError(provider, "no_answer");
    }
  }
  throw new PlanError(provider, "no_answer");
}

/** The provider refused even a token it had just made, so only signing in again
 *  helps. Leaves a newer token alone. */
export async function dropToken(ctx: ActionCtx, owner: PlanOwner, { id, token }: UsableToken) {
  const { userId, provider } = owner;
  const row: ConnectionInUse = await ctx.runQuery(internal.aiPlans.connections.inUse, { userId, provider });
  if ("problem" in row || row.id !== id || (await read(ctx, owner, row)) !== token) return;
  await ctx.runMutation(internal.aiPlans.refresh.signedOut, { id, accessTokenCipher: row.accessTokenCipher });
}

async function read(ctx: ActionCtx, owner: PlanOwner, { id, accessTokenCipher }: Connection) {
  try {
    return await unseal(owner, "access", accessTokenCipher);
  } catch {
    // A changed AI_PLAN_ENCRYPTION_KEY: the tokens are gone for good.
    console.error("ai_plan_unreadable", owner);
    await ctx.runMutation(internal.aiPlans.refresh.signedOut, { id, accessTokenCipher });
    throw new PlanError(owner.provider, "needs_reconnect");
  }
}

async function refresh(
  ctx: ActionCtx,
  owner: PlanOwner,
  { id, accessTokenCipher, refreshTokenCipher }: Connection,
): Promise<"look_again" | "busy" | "no_answer"> {
  const lease = crypto.randomUUID();
  const signedOut = async (held: { lease?: string }) => {
    await ctx.runMutation(internal.aiPlans.refresh.signedOut, { id, accessTokenCipher, ...held });
    return "look_again" as const;
  };
  if (!refreshTokenCipher) return await signedOut({});

  const turn = await ctx.runMutation(internal.aiPlans.refresh.takeLease, { id, accessTokenCipher, lease });
  if (turn !== "yours") return turn;

  const plan = providerFor(owner.provider);
  const refreshToken = await unseal(owner, "refresh", refreshTokenCipher).catch(() => null);
  if (refreshToken === null) {
    console.error("ai_plan_unreadable", owner);
    return await signedOut({ lease });
  }
  const answer = (await plan?.refresh(refreshToken)) ?? { kind: "no_answer" as const };
  switch (answer.kind) {
    case "refreshed": {
      const { tokens } = answer;
      /* Without a new refresh token the old one keeps working. It's encrypted
         again too, so nothing here waits on an old key. */
      const sealed = await sealTokens(owner, { ...tokens, refreshToken: tokens.refreshToken ?? refreshToken });
      await ctx.runMutation(internal.aiPlans.refresh.save, {
        id,
        ...owner,
        refreshedFrom: accessTokenCipher,
        ...sealed,
      });
      return "look_again";
    }
    case "refused":
      return await signedOut({ lease });
    case "no_answer":
      await ctx.runMutation(internal.aiPlans.refresh.rest, { id, lease });
      return "no_answer";
  }
}

const rowArgs = { id: v.id("aiPlanConnections") };

/** Lets one caller refresh. `accessTokenCipher` is the token it saw expire:
 *  if the row has another by now, somebody was faster. */
export const takeLease = internalMutation({
  args: { ...rowArgs, accessTokenCipher: v.string(), lease: v.string() },
  handler: async (ctx, { id, accessTokenCipher, lease }): Promise<"yours" | "busy" | "no_answer" | "look_again"> => {
    const row = await ctx.db.get(id);
    if (row?.state.kind !== "connected" || row.state.accessTokenCipher !== accessTokenCipher) return "look_again";
    const now = Date.now();
    if (row.refreshing && row.refreshing.until > now) return row.refreshing.failed ? "no_answer" : "busy";
    await ctx.db.patch(id, { refreshing: { lease, until: now + LEASE_MS, failed: false } });
    return "yours";
  },
});

/** Saves refreshed tokens in place of the ones they came from, also when the
 *  lease ran out meanwhile: the old refresh token may no longer work. */
export const save = internalMutation({
  args: { ...rowArgs, ...ownerFields, refreshedFrom: v.string(), ...sealedTokensFields },
  handler: async (ctx, { id, userId, provider, refreshedFrom, ...tokens }): Promise<null> => {
    const row = await ctx.db.get(id);
    /* Disconnected or signed out meanwhile, so the new tokens go too. */
    if (row?.state.kind !== "connected") {
      await queueRevoke(ctx, { userId, provider }, tokens);
      return null;
    }
    /* Somebody was faster. Theirs are from the same sign-in, and revoking
       these could end it. */
    if (row.state.accessTokenCipher !== refreshedFrom) return null;
    await ctx.db.patch(id, {
      state: { kind: "connected", ...tokens },
      refreshing: undefined,
    });
    return null;
  },
});

export const rest = internalMutation({
  args: { ...rowArgs, lease: v.string() },
  handler: async (ctx, { id, lease }): Promise<null> => {
    const row = await ctx.db.get(id);
    if (row?.refreshing?.lease !== lease) return null;
    await ctx.db.patch(id, { refreshing: { lease, until: Date.now() + REST_MS, failed: true } });
    return null;
  },
});

/** Drops tokens that no longer work, unless the row has newer ones. Whoever
 *  learned it from a refresh names its lease: if that ran out, someone else is
 *  asking by now, and their answer counts. */
export const signedOut = internalMutation({
  args: { ...rowArgs, accessTokenCipher: v.string(), lease: v.optional(v.string()) },
  handler: async (ctx, { id, accessTokenCipher, lease }): Promise<null> => {
    const row = await ctx.db.get(id);
    if (row?.state.kind !== "connected" || row.state.accessTokenCipher !== accessTokenCipher) return null;
    if (lease !== undefined && row.refreshing?.lease !== lease) return null;
    await ctx.db.patch(id, {
      state: { kind: "needs_reconnect" },
      refreshing: undefined,
      limitedUntil: undefined,
    });
    return null;
  },
});
