import { ConvexError, v } from "convex/values";

import { internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import {
  internalMutation,
  internalQuery,
  type MutationCtx,
  type QueryCtx,
} from "../_generated/server";
import {
  hasControls,
  holdOn,
  workspaceAllows,
  WORKSPACE_OFF_MESSAGE,
  type Hold,
} from "../aiPlans/controls";
import {
  decryptSecret,
  encryptSecret,
  isKeyringConfigured,
} from "../inference/crypto";
import { assertStillHere } from "./access";
import { checkKey, refusalMessage } from "./check";
import { KEY_PROVIDERS } from "./providers";
import { takeOrRefuse } from "./quota";
import { isKeyProviderOn, providersOn } from "./switches";
import {
  modelKeyProvider,
  modelKeyStatus,
  type ModelKeyProvider,
  type ModelKeyStatus,
} from "./tables";
import { action, actionAfterReading, mutation, query } from "../membership/guard";

const MAX_KEY_LENGTH = 512;

/** All the client ever learns about a saved key. */
export type ModelKeyView = {
  provider: ModelKeyProvider;
  last4: string;
  status: ModelKeyStatus;
  verifiedAt?: number;
  createdAt: number;
  paused?: true;
};

export type ModelKeySettings = {
  key: ModelKeyView | null;
  /** Who a key can be saved for here, in the order Settings lists them. */
  providers: ModelKeyProvider[];
  /** The deployment has its own OpenRouter key, so a user key is optional. */
  deploymentKey: boolean;
  /** MODEL_KEY_ENCRYPTION_KEY is set, so keys can be saved at all. */
  canStore: boolean;
  /** A saved key can be paused here. */
  canPause?: true;
  /** Their workspace doesn't let them use keys of their own. */
  workspaceOff?: true;
};

function toView(
  row: Pick<
    Doc<"userModelKeys">,
    "provider" | "last4" | "status" | "verifiedAt" | "createdAt" | "pausedAt"
  >,
): ModelKeyView {
  return {
    provider: row.provider,
    last4: row.last4,
    status: row.status,
    verifiedAt: row.verifiedAt,
    createdAt: row.createdAt,
    ...(row.pausedAt === undefined ? {} : { paused: true }),
  };
}

async function requireUserId(ctx: {
  auth: { getUserIdentity: () => Promise<{ subject: string } | null> };
}): Promise<string> {
  const identity = await ctx.auth.getUserIdentity();
  if (!identity) throw new ConvexError("Sign in to manage your model keys.");
  return identity.subject;
}

export function findKey(ctx: QueryCtx, userId: string, provider: ModelKeyProvider) {
  return ctx.db
    .query("userModelKeys")
    .withIndex("by_userId_and_provider", (q) =>
      q.eq("userId", userId).eq("provider", provider),
    )
    .unique();
}

function findRemovals(ctx: QueryCtx, userId: string, provider: ModelKeyProvider) {
  return ctx.db
    .query("modelKeyRemovals")
    .withIndex("by_userId_and_provider", (q) =>
      q.eq("userId", userId).eq("provider", provider),
    )
    .unique();
}

/** Makes a save that is still being checked end without a key. */
export async function countRemoval(ctx: MutationCtx, userId: string, provider: ModelKeyProvider) {
  const removals = await findRemovals(ctx, userId, provider);
  if (removals) await ctx.db.patch(removals._id, { count: removals.count + 1 });
  else await ctx.db.insert("modelKeyRemovals", { userId, provider, count: 1 });
}

/* Parse what the user pasted. Copying from a dashboard often drags along
   whitespace or a stray line break, so trim the ends and reject the rest. */
function parsePastedKey(provider: ModelKeyProvider, raw: string): string {
  const { name, keysPage } = KEY_PROVIDERS[provider];
  const key = raw.trim();
  if (!key) throw new ConvexError(`Paste your ${name} key first.`);
  if (key.length > MAX_KEY_LENGTH) {
    throw new ConvexError(`That's too long to be an ${name} key. Copy it again from ${keysPage}.`);
  }
  if (/\s/.test(key)) {
    throw new ConvexError(`That key has spaces in it. Copy it again from ${keysPage}.`);
  }
  return key;
}

function requireSwitchedOn(provider: ModelKeyProvider) {
  if (!isKeyProviderOn(provider)) {
    throw new ConvexError(`Your own ${KEY_PROVIDERS[provider].name} key isn't switched on here yet.`);
  }
}

function requireKeyring() {
  if (!isKeyringConfigured("modelKeys")) {
    throw new ConvexError(
      "This deployment can't store model keys yet. Ask its admin to set MODEL_KEY_ENCRYPTION_KEY.",
    );
  }
}

/** The signed-in user's key status for Settings > Models. Never the key. */
export const settings = query({
  args: { provider: modelKeyProvider },
  handler: async (ctx, { provider }): Promise<ModelKeySettings | null> => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity || !isKeyProviderOn(provider)) return null;
    const { subject: userId } = identity;
    const row = await findKey(ctx, userId, provider);
    const controls = hasControls(userId);
    return {
      key: row ? toView(controls ? row : { ...row, pausedAt: undefined }) : null,
      providers: providersOn(),
      deploymentKey: Boolean(process.env.OPENROUTER_API_KEY),
      canStore: isKeyringConfigured("modelKeys"),
      ...(controls ? { canPause: true as const } : {}),
      ...(controls && !(await workspaceAllows(ctx, userId)) ? { workspaceOff: true as const } : {}),
    };
  },
});

/** Check a pasted key with its provider, then save it encrypted. A key the
 *  provider turns down is never saved, so a typo can't replace a working key.
 *  If the provider can't be reached the key is saved as unverified, unless
 *  there's a working key to keep. A Remove during the check wins,
 *  and so does losing their seat, also when they've been let back in since. */
export const save = actionAfterReading({
  args: { provider: modelKeyProvider, apiKey: v.string() },
  read: async (ctx, { provider }): Promise<number> => {
    const userId = (await ctx.auth.getUserIdentity())?.subject;
    return userId ? await ctx.runQuery(internal.modelKeys.manage.removals, { userId, provider }) : 0;
  },
  handler: async (ctx, { provider, apiKey }, removals): Promise<ModelKeyView> => {
    const userId = await requireUserId(ctx);
    requireSwitchedOn(provider);
    requireKeyring();
    const allowed: boolean = await ctx.runQuery(internal.aiPlans.controls.allowedByWorkspace, { userId });
    if (!allowed) throw new ConvexError(WORKSPACE_OFF_MESSAGE);
    const key = parsePastedKey(provider, apiKey);

    await takeOrRefuse(ctx, userId);
    const check = await checkKey(provider, key);
    if (check === "invalid" || check === "not_allowed") {
      throw new ConvexError(refusalMessage(provider, check));
    }
    const { name } = KEY_PROVIDERS[provider];
    const saved = await ctx.runMutation(internal.modelKeys.manage.storeKey, {
      userId,
      provider,
      keyCipher: await encryptSecret(key, "modelKeys"),
      last4: key.slice(-4),
      status: check === "valid" ? "valid" : "unverified",
      removals,
    });
    if (saved === "workspace_off") throw new ConvexError(WORKSPACE_OFF_MESSAGE);
    if (saved === "removed") {
      throw new ConvexError(
        `You removed your ${name} key while we checked the new one, so we didn't save it. Paste it again if you want to use it.`,
      );
    }
    if (saved === "kept") {
      throw new ConvexError(
        `Couldn't reach ${name} to check that key, so we kept your current one. Try again in a moment.`,
      );
    }
    return saved;
  },
});

/** Ask the provider about the saved key again. */
export const recheck = action({
  args: { provider: modelKeyProvider },
  handler: async (ctx, { provider }): Promise<ModelKeyView> => {
    const userId = await requireUserId(ctx);
    requireSwitchedOn(provider);
    const { name } = KEY_PROVIDERS[provider];
    const row = await ctx.runQuery(internal.modelKeys.manage.keyForResolver, {
      userId,
      provider,
    });
    if (!row) throw new ConvexError(`There's no saved key to check for ${name}.`);
    if (row.held === "workspace_off") throw new ConvexError(WORKSPACE_OFF_MESSAGE);
    if (row.held === "paused") throw new ConvexError(`Resume your ${name} key to check it.`);

    let key: string;
    try {
      key = await decryptSecret(row.keyCipher, "modelKeys");
    } catch {
      throw new ConvexError(
        `Your saved ${name} key can't be read anymore. Remove it and paste it again.`,
      );
    }
    await takeOrRefuse(ctx, userId);
    const check = await checkKey(provider, key);
    if (check === "unreachable") {
      throw new ConvexError(`Couldn't reach ${name} to check your key. Try again in a moment.`);
    }
    const view = await ctx.runMutation(internal.modelKeys.manage.recordCheck, {
      id: row._id,
      keyCipher: row.keyCipher,
      status: check === "valid" ? "valid" : "invalid",
    });
    if (!view) throw new ConvexError(`That ${name} key changed while we checked it.`);
    /* The row says it was turned down. Only this says why. */
    if (check === "not_allowed") throw new ConvexError(refusalMessage(provider, check));
    return view;
  },
});

/** Turns a saved key off, or on again, without touching it. */
export const setPaused = mutation({
  args: { provider: modelKeyProvider, paused: v.boolean() },
  handler: async (ctx, { provider, paused }): Promise<null> => {
    const userId = await requireUserId(ctx);
    if (!hasControls(userId)) return null;
    const row = await findKey(ctx, userId, provider);
    if (row && (row.pausedAt !== undefined) !== paused) {
      await ctx.db.patch(row._id, { pausedAt: paused ? Date.now() : undefined });
    }
    return null;
  },
});

export const remove = mutation({
  args: { provider: modelKeyProvider },
  handler: async (ctx, { provider }) => {
    const userId = await requireUserId(ctx);
    const row = await findKey(ctx, userId, provider);
    if (row) await ctx.db.delete(row._id);
    if (provider !== "openrouter") await countRemoval(ctx, userId, provider);
    return null;
  },
});

/** How many times this person has removed a key for this provider, or lost it
 *  with their seat. */
export const removals = internalQuery({
  args: { userId: v.string(), provider: modelKeyProvider },
  handler: async (ctx, { userId, provider }): Promise<number> =>
    (await findRemovals(ctx, userId, provider))?.count ?? 0,
});

/** Server-only: the cipher the resolver decrypts right before a request. */
export const keyForResolver = internalQuery({
  args: { userId: v.string(), provider: modelKeyProvider },
  handler: async (
    ctx,
    { userId, provider },
  ): Promise<{
    _id: Id<"userModelKeys">;
    keyCipher: string;
    status: ModelKeyStatus;
    verifiedAt?: number;
    held?: Hold;
  } | null> => {
    const row = await findKey(ctx, userId, provider);
    if (!row) return null;
    const held = await holdOn(ctx, userId, row);
    return {
      _id: row._id,
      keyCipher: row.keyCipher,
      status: row.status,
      verifiedAt: row.verifiedAt,
      ...(held ? { held } : {}),
    };
  },
});

/** Insert or replace the user's key for a provider (one row per pair). Nothing
 *  is saved when an unverified key would replace a working one ("kept"), when
 *  they removed theirs since `removals` was read ("removed"), or when their
 *  workspace stopped allowing it ("workspace_off"). Refused once they've left.
 *  A paused key that is replaced stays paused. */
export const storeKey = internalMutation({
  args: {
    userId: v.string(),
    provider: modelKeyProvider,
    keyCipher: v.string(),
    last4: v.string(),
    status: modelKeyStatus,
    removals: v.number(),
  },
  handler: async (ctx, { removals, ...args }): Promise<ModelKeyView | "kept" | "removed" | "workspace_off"> => {
    await assertStillHere(ctx, args.userId);
    if (!(await workspaceAllows(ctx, args.userId))) return "workspace_off";
    const removed = await findRemovals(ctx, args.userId, args.provider);
    if ((removed?.count ?? 0) !== removals) return "removed";
    const existing = await findKey(ctx, args.userId, args.provider);
    if (args.status === "unverified" && existing?.status === "valid") return "kept";
    const now = Date.now();
    const fields = {
      ...args,
      verifiedAt: args.status === "unverified" ? undefined : now,
      createdAt: now,
      ...(existing?.pausedAt === undefined ? {} : { pausedAt: existing.pausedAt }),
    };
    if (existing) {
      await ctx.db.replace(existing._id, fields);
    } else {
      await ctx.db.insert("userModelKeys", fields);
    }
    return toView(fields);
  },
});

/** Record a check result, unless the key was replaced or removed mid-check.
 *  No status means OpenRouter didn't answer: the row keeps the one it has, so
 *  a slow check can't undo a newer answer. The exception is a "valid" from
 *  before `refusedAt`, when OpenRouter refused a request made with this key:
 *  that goes back to unverified. Only this mutation can tell which came
 *  first, because another check can land after the caller read the row. */
export const recordCheck = internalMutation({
  args: {
    id: v.id("userModelKeys"),
    keyCipher: v.string(),
    status: v.optional(modelKeyStatus),
    refusedAt: v.optional(v.number()),
  },
  handler: async (ctx, { id, keyCipher, refusedAt, ...check }) => {
    const row = await ctx.db.get(id);
    if (!row || row.keyCipher !== keyCipher) return null;
    const doubted =
      row.status === "valid" &&
      refusedAt !== undefined &&
      (row.verifiedAt ?? 0) <= refusedAt;
    const status = check.status ?? (doubted ? "unverified" : row.status);
    const verifiedAt =
      check.status || status === "invalid" ? Date.now() : row.verifiedAt;
    await ctx.db.patch(id, { status, verifiedAt });
    return toView({ ...row, status, verifiedAt });
  },
});
