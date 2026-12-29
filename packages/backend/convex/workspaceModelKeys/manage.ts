import { ConvexError, v } from "convex/values";

import { internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import { internalMutation, internalQuery, type MutationCtx, type QueryCtx } from "../_generated/server";
import {
  action,
  activeMembershipFor,
  appError,
  mutation,
  query,
  requireMember,
  roleAtLeast,
} from "../membership/guard";
import { takeOrRefuse } from "../modelKeys/quota";
import { confirmOpenRouterKey } from "./check";
import { modelKeyProvider, modelKeyStatus, type ModelKeyProvider, type ModelKeyStatus } from "../modelKeys/tables";
import { recordWorkspaceEvent } from "../workspaceEvents/record";
import { companyKeyOn } from "./switch";
import { adminKeyView, companyKeySettings, type AdminKeyView, type CompanyKeySettings } from "./tables";
import { canStoreWorkspaceKeys, openWorkspaceKey, sealWorkspaceKey } from "./vault";

const MAX_KEY_LENGTH = 512;
const PROVIDER: ModelKeyProvider = "openrouter";

type StoreResult =
  | { ok: true; key: AdminKeyView }
  | { ok: false; reason: "off" | "forbidden" | "kept" | "changed" };

function off(): never {
  throw new ConvexError("Company keys are turned off.");
}

function requireStore() {
  if (!canStoreWorkspaceKeys()) {
    throw new ConvexError(
      "This deployment can't store model keys yet. Ask its admin to set MODEL_KEY_ENCRYPTION_KEY.",
    );
  }
}

function parsePastedKey(raw: string): string {
  const key = raw.trim();
  if (!key) throw new ConvexError("Paste the workspace key first.");
  if (key.length > MAX_KEY_LENGTH) throw new ConvexError("That's too long to be a key.");
  if (/\s/.test(key)) {
    throw new ConvexError("That key has spaces in it. Copy it again.");
  }
  return key;
}

function toAdminView(
  row: Pick<
    Doc<"workspaceModelKeys">,
    "provider" | "last4" | "status" | "verifiedAt" | "addedByUserId" | "addedByName" | "addedAt"
  >,
): AdminKeyView {
  return {
    provider: row.provider,
    last4: row.last4,
    status: row.status,
    ...(row.verifiedAt !== undefined ? { verifiedAt: row.verifiedAt } : {}),
    addedByUserId: row.addedByUserId,
    ...(row.addedByName ? { addedByName: row.addedByName } : {}),
    addedAt: row.addedAt,
  };
}

async function removalGeneration(ctx: { db: QueryCtx["db"] }, workspaceId: Id<"workspaces">) {
  const row = await ctx.db
    .query("workspaceKeyRemovals")
    .withIndex("by_workspaceId", (q) => q.eq("workspaceId", workspaceId))
    .unique();
  return row?.generation ?? 0;
}

async function noteRemoval(ctx: { db: MutationCtx["db"] }, workspaceId: Id<"workspaces">) {
  const row = await ctx.db
    .query("workspaceKeyRemovals")
    .withIndex("by_workspaceId", (q) => q.eq("workspaceId", workspaceId))
    .unique();
  if (row) await ctx.db.patch(row._id, { generation: row.generation + 1 });
  else await ctx.db.insert("workspaceKeyRemovals", { workspaceId, generation: 1 });
}

function findKey(ctx: { db: QueryCtx["db"] }, workspaceId: Id<"workspaces">, provider: ModelKeyProvider) {
  return ctx.db
    .query("workspaceModelKeys")
    .withIndex("by_workspaceId_and_provider", (q) =>
      q.eq("workspaceId", workspaceId).eq("provider", provider),
    )
    .collect();
}

/** An active owner or admin of this workspace. Not the caller's newest seat. */
async function adminSeat(ctx: { db: QueryCtx["db"] }, workspaceId: Id<"workspaces">, userId: string) {
  for (const role of ["owner", "admin"] as const) {
    const seats = ctx.db
      .query("memberships")
      .withIndex("by_workspace_status_role", (q) =>
        q.eq("workspaceId", workspaceId).eq("status", "active").eq("role", role),
      );
    for await (const seat of seats) {
      if (seat.userId === userId) return seat;
    }
  }
  return null;
}

async function nameInWorkspace(ctx: { db: QueryCtx["db"] }, workspaceId: Id<"workspaces">, userId: string) {
  const account = await ctx.db
    .query("clerkUsers")
    .withIndex("by_subject", (q) => q.eq("subject", userId))
    .first();
  const mirrored = account?.name?.trim();
  if (mirrored) return mirrored;
  const seats = ctx.db.query("memberships").withIndex("by_user", (q) => q.eq("userId", userId));
  for await (const seat of seats) {
    if (seat.workspaceId === workspaceId && seat.name?.trim()) return seat.name.trim();
  }
  return undefined;
}

/** Whether this workspace has a key, and who added it. Null while the
 *  switch is off, before any row is read. Members never receive the key
 *  or its last four characters. */
export const settings = query({
  args: {},
  returns: companyKeySettings,
  handler: async (ctx): Promise<CompanyKeySettings> => {
    if (!companyKeyOn()) return null;
    const member = await requireMember(ctx);
    const [row] = await findKey(ctx, member.workspaceId, PROVIDER);
    if (member.role === "member") {
      return {
        role: "member",
        key: row
          ? {
              addedByUserId: row.addedByUserId,
              ...(row.addedByName ? { addedByName: row.addedByName } : {}),
              addedAt: row.addedAt,
            }
          : null,
      };
    }
    return {
      role: member.role,
      canStore: canStoreWorkspaceKeys(),
      key: row ? toAdminView(row) : null,
    };
  },
});

/** Check a pasted key, then save it encrypted and bound to this workspace.
 *  A key the provider turns down is never saved. If the provider can't be
 *  reached, an unverified key is saved unless a working one would be replaced. */
export const save = action({
  args: { apiKey: v.string() },
  returns: adminKeyView,
  handler: async (ctx, { apiKey }): Promise<AdminKeyView> => {
    if (!companyKeyOn()) off();
    const member = await requireMember(ctx, { minRole: "admin" });
    requireStore();
    const key = parsePastedKey(apiKey);
    await takeOrRefuse(ctx, member.userId);
    const basis = await ctx.runQuery(internal.workspaceModelKeys.manage.basisForSave, {
      userId: member.userId,
      workspaceId: member.workspaceId,
    });
    if (!basis) off();
    if (!basis.allowed) throw appError("FORBIDDEN", "You do not have permission to do that.");
    const check = await confirmOpenRouterKey(key);
    if (check === "invalid") {
      throw new ConvexError("OpenRouter didn't accept that key. Copy a fresh one and try again.");
    }
    const stored: StoreResult = await ctx.runMutation(internal.workspaceModelKeys.manage.storeKey, {
      userId: member.userId,
      workspaceId: member.workspaceId,
      expectedId: basis.rowId,
      expectedCipher: basis.keyCipher,
      expectedGeneration: basis.generation,
      provider: PROVIDER,
      keyCipher: await sealWorkspaceKey(member.workspaceId, PROVIDER, key),
      last4: key.slice(-4),
      status: check === "valid" ? "valid" : "unverified",
    });
    if (!stored.ok) {
      if (stored.reason === "kept") {
        throw new ConvexError(
          "Couldn't reach OpenRouter to check that key, so the current one was kept. Try again in a moment.",
        );
      }
      if (stored.reason === "changed") {
        throw new ConvexError("That key changed while it was being checked. Look again before saving.");
      }
      if (stored.reason === "off") off();
      throw appError("FORBIDDEN", "You do not have permission to do that.");
    }
    return stored.key;
  },
});

/** Ask the provider about the saved key again. */
export const recheck = action({
  args: {},
  returns: adminKeyView,
  handler: async (ctx): Promise<AdminKeyView> => {
    if (!companyKeyOn()) off();
    const member = await requireMember(ctx, { minRole: "admin" });
    const row: {
      _id: Id<"workspaceModelKeys">;
      keyCipher: string;
      status: ModelKeyStatus;
    } | null = await ctx.runQuery(internal.workspaceModelKeys.manage.keyForAdmin, {
      userId: member.userId,
    });
    if (!row) throw new ConvexError("There's no saved key to check.");
    let key: string;
    try {
      key = await openWorkspaceKey(member.workspaceId, PROVIDER, row.keyCipher);
    } catch {
      throw new ConvexError("The saved key can't be read anymore. Remove it and paste it again.");
    }
    await takeOrRefuse(ctx, member.userId);
    const check = await confirmOpenRouterKey(key);
    if (check === "unreachable") {
      throw new ConvexError("Couldn't reach OpenRouter to check the key. Try again in a moment.");
    }
    const view: AdminKeyView | null = await ctx.runMutation(internal.workspaceModelKeys.manage.recordCheck, {
      id: row._id,
      keyCipher: row.keyCipher,
      workspaceId: member.workspaceId,
      status: check,
    });
    if (!view) throw new ConvexError("That key changed while it was being checked.");
    return view;
  },
});

export const remove = mutation({
  args: {},
  returns: v.null(),
  handler: async (ctx) => {
    if (!companyKeyOn()) off();
    const member = await requireMember(ctx, { minRole: "admin" });
    const [row] = await findKey(ctx, member.workspaceId, PROVIDER);
    if (!row) return null;
    await ctx.db.delete(row._id);
    await noteRemoval(ctx, member.workspaceId);
    await recordWorkspaceEvent(ctx, member, { kind: "company_key_removed", provider: PROVIDER });
    return null;
  },
});

/** Cipher for an admin recheck. Null when the switch is off, the seat is
 *  not an active admin, or there is no row. The switch is checked before
 *  the table is read. */
export const keyForAdmin = internalQuery({
  args: { userId: v.string() },
  handler: async (ctx, { userId }) => {
    if (!companyKeyOn()) return null;
    const seat = await activeMembershipFor(ctx, userId);
    if (!seat || !roleAtLeast(seat.role, "admin")) return null;
    const [row] = await findKey(ctx, seat.workspaceId, PROVIDER);
    return row ? { _id: row._id, keyCipher: row.keyCipher, status: row.status } : null;
  },
});

/** Cipher for a reply this member asked for. Null, and the table is not
 *  read, while the switch is off. A removed seat or another workspace's
 *  member does not receive this row. */
export const keyForReply = internalQuery({
  args: { userId: v.string() },
  handler: async (ctx, { userId }) => {
    if (!companyKeyOn()) return null;
    const seat = await activeMembershipFor(ctx, userId);
    if (!seat) return null;
    const [row] = await findKey(ctx, seat.workspaceId, PROVIDER);
    if (!row) return null;
    return {
      _id: row._id,
      workspaceId: seat.workspaceId,
      keyCipher: row.keyCipher,
      status: row.status,
      verifiedAt: row.verifiedAt,
    };
  },
});

const boundReplyRead = v.union(
  v.object({
    outcome: v.literal("open"),
    keyCipher: v.string(),
    status: modelKeyStatus,
    verifiedAt: v.optional(v.number()),
  }),
  v.object({
    outcome: v.literal("stop"),
    reason: v.union(v.literal("left"), v.literal("off"), v.literal("gone"), v.literal("rotated")),
  }),
);

/** The row a reply was sent on, read only while this person still has an
 *  active seat in that workspace. The seat check and the row read are one
 *  query, so a seat that ends between them cannot open the cipher. The
 *  cipher is not returned when the seat is gone, the switch is off, the
 *  row is missing, or a replace has written a different cipher than the
 *  one this request already opened. */
export const boundKeyForReply = internalQuery({
  args: {
    userId: v.string(),
    id: v.id("workspaceModelKeys"),
    workspaceId: v.id("workspaces"),
    expectedCipher: v.optional(v.string()),
  },
  returns: boundReplyRead,
  handler: async (ctx, { userId, id, workspaceId, expectedCipher }) => {
    if (!companyKeyOn()) return { outcome: "stop" as const, reason: "off" as const };
    const seat = await activeMembershipFor(ctx, userId);
    if (seat?.workspaceId !== workspaceId) return { outcome: "stop" as const, reason: "left" as const };
    const row = await ctx.db.get(id);
    if (!row || row.workspaceId !== workspaceId || row.provider !== PROVIDER) {
      return { outcome: "stop" as const, reason: "gone" as const };
    }
    if (expectedCipher !== undefined && row.keyCipher !== expectedCipher) {
      return { outcome: "stop" as const, reason: "rotated" as const };
    }
    return {
      outcome: "open" as const,
      keyCipher: row.keyCipher,
      status: row.status,
      ...(row.verifiedAt !== undefined ? { verifiedAt: row.verifiedAt } : {}),
    };
  },
});

/** The workspace and row a save is bound to. Null while the switch is off,
 *  before the table is read. The seat is this workspace's, not whichever
 *  seat is active when the check later finishes. */
export const basisForSave = internalQuery({
  args: { userId: v.string(), workspaceId: v.id("workspaces") },
  returns: v.union(
    v.null(),
    v.object({
      allowed: v.boolean(),
      rowId: v.union(v.id("workspaceModelKeys"), v.null()),
      keyCipher: v.union(v.string(), v.null()),
      generation: v.number(),
    }),
  ),
  handler: async (ctx, { userId, workspaceId }) => {
    if (!companyKeyOn()) return null;
    const seat = await adminSeat(ctx, workspaceId, userId);
    if (!seat) return { allowed: false, rowId: null, keyCipher: null, generation: 0 };
    const [row] = await findKey(ctx, workspaceId, PROVIDER);
    return {
      allowed: true,
      rowId: row?._id ?? null,
      keyCipher: row?.keyCipher ?? null,
      generation: await removalGeneration(ctx, workspaceId),
    };
  },
});

/** Insert or replace the row the save started with. Writes only in that
 *  workspace, and only while the caller is still an admin there. A row that
 *  was removed is not put back. An unverified check does not replace a
 *  working key. */
export const storeKey = internalMutation({
  args: {
    userId: v.string(),
    workspaceId: v.id("workspaces"),
    expectedId: v.union(v.id("workspaceModelKeys"), v.null()),
    expectedCipher: v.union(v.string(), v.null()),
    expectedGeneration: v.number(),
    provider: modelKeyProvider,
    keyCipher: v.string(),
    last4: v.string(),
    status: modelKeyStatus,
  },
  handler: async (ctx, args): Promise<StoreResult> => {
    if (!companyKeyOn()) return { ok: false, reason: "off" };
    const seat = await adminSeat(ctx, args.workspaceId, args.userId);
    if (!seat) return { ok: false, reason: "forbidden" };
    if ((await removalGeneration(ctx, args.workspaceId)) !== args.expectedGeneration) {
      return { ok: false, reason: "changed" };
    }
    const rows = await findKey(ctx, args.workspaceId, args.provider);
    const matched = args.expectedId === null ? null : (rows.find((row) => row._id === args.expectedId) ?? null);
    if (args.expectedId === null) {
      if (rows.length > 0) return { ok: false, reason: "changed" };
    } else if (!matched || matched.keyCipher !== args.expectedCipher) {
      return { ok: false, reason: "changed" };
    }
    if (args.status === "unverified" && matched?.status === "valid") {
      return { ok: false, reason: "kept" };
    }
    for (const extra of rows) {
      if (extra._id !== matched?._id) await ctx.db.delete(extra._id);
    }
    const now = Date.now();
    const fields = {
      workspaceId: args.workspaceId,
      provider: args.provider,
      keyCipher: args.keyCipher,
      last4: args.last4,
      status: args.status,
      verifiedAt: args.status === "unverified" ? undefined : now,
      addedByUserId: args.userId,
      addedByName: await nameInWorkspace(ctx, args.workspaceId, args.userId),
      addedAt: now,
    };
    if (matched) await ctx.db.replace(matched._id, fields);
    else await ctx.db.insert("workspaceModelKeys", fields);
    await recordWorkspaceEvent(ctx, { workspaceId: args.workspaceId, userId: args.userId }, {
      kind: matched ? "company_key_replaced" : "company_key_saved",
      provider: args.provider,
    });
    return { ok: true, key: toAdminView(fields) };
  },
});

/** Record a check, unless the key was replaced or the switch was turned off.
 *  No status means the provider didn't answer: the row keeps what it has. */
export const recordCheck = internalMutation({
  args: {
    id: v.id("workspaceModelKeys"),
    keyCipher: v.string(),
    workspaceId: v.optional(v.id("workspaces")),
    status: v.optional(modelKeyStatus),
    refusedAt: v.optional(v.number()),
  },
  handler: async (ctx, { id, keyCipher, workspaceId, refusedAt, ...check }): Promise<AdminKeyView | null> => {
    if (!companyKeyOn()) return null;
    const row = await ctx.db.get(id);
    if (!row || row.keyCipher !== keyCipher) return null;
    if (workspaceId && row.workspaceId !== workspaceId) return null;
    const doubted =
      row.status === "valid" && refusedAt !== undefined && (row.verifiedAt ?? 0) <= refusedAt;
    const status = check.status ?? (doubted ? "unverified" : row.status);
    const verifiedAt = check.status || status === "invalid" ? Date.now() : row.verifiedAt;
    await ctx.db.patch(id, { status, verifiedAt });
    return toAdminView({ ...row, status, verifiedAt });
  },
});
