import { ConvexError, v } from "convex/values";

import { mutation, query } from "./membership/guard";
import type { Doc, Id } from "./_generated/dataModel";

// Legacy local memory cap. New extraction/search is handled by Supermemory,
// but old local rows can still be viewed from historical message indicators.
const MAX_MEMORY_LENGTH = 300;

type MemoryView = {
  id: Id<"memories">;
  text: string;
  createdAt: number;
  updatedAt: number;
};

function toView(row: Doc<"memories">): MemoryView {
  return {
    id: row._id,
    text: row.text,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

async function requireUserId(ctx: {
  auth: { getUserIdentity: () => Promise<{ subject: string } | null> };
}) {
  const identity = await ctx.auth.getUserIdentity();
  if (!identity) throw new ConvexError("Not authenticated");
  return identity.subject;
}

/** The signed-in user's memories, newest first. */
export const listMemories = query({
  args: {},
  handler: async (ctx): Promise<MemoryView[]> => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) return [];
    const rows = await ctx.db
      .query("memories")
      .withIndex("by_user", (q) => q.eq("userId", identity.subject))
      .collect();
    return rows.sort((a, b) => b.createdAt - a.createdAt).map(toView);
  },
});

/** The specific memories saved by one assistant turn (for the message
 * indicator modal). Skips any since deleted or not owned by the caller. */
export const getMemoriesByIds = query({
  args: { ids: v.array(v.id("memories")) },
  handler: async (ctx, { ids }): Promise<MemoryView[]> => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) return [];
    const rows = await Promise.all(ids.map((id) => ctx.db.get(id)));
    return rows
      .filter(
        (row): row is Doc<"memories"> =>
          row !== null && row.userId === identity.subject,
      )
      .map(toView);
  },
});

/** Whether memory is on for the signed-in user. Defaults to on. */
export const getMemorySettings = query({
  args: {},
  handler: async (ctx): Promise<{ enabled: boolean }> => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) return { enabled: true };
    const row = await ctx.db
      .query("memorySettings")
      .withIndex("by_user", (q) => q.eq("userId", identity.subject))
      .unique();
    return { enabled: row?.enabled ?? true };
  },
});

/** Turn memory on or off for the signed-in user. */
export const setMemoryEnabled = mutation({
  args: { enabled: v.boolean() },
  handler: async (ctx, { enabled }) => {
    const userId = await requireUserId(ctx);
    const existing = await ctx.db
      .query("memorySettings")
      .withIndex("by_user", (q) => q.eq("userId", userId))
      .unique();
    if (existing) {
      await ctx.db.patch(existing._id, { enabled, updatedAt: Date.now() });
    } else {
      await ctx.db.insert("memorySettings", {
        userId,
        enabled,
        updatedAt: Date.now(),
      });
    }
    return null;
  },
});

/** Edit a memory's text. An empty value deletes it. */
export const updateMemory = mutation({
  args: { id: v.id("memories"), text: v.string() },
  handler: async (ctx, { id, text }) => {
    const userId = await requireUserId(ctx);
    const row = await ctx.db.get(id);
    if (!row || row.userId !== userId) throw new Error("Memory not found");

    const trimmed = text.trim().slice(0, MAX_MEMORY_LENGTH);
    if (!trimmed) {
      await ctx.db.delete(id);
      return null;
    }
    await ctx.db.patch(id, { text: trimmed, updatedAt: Date.now() });
    return null;
  },
});

/** Delete a single memory. */
export const deleteMemory = mutation({
  args: { id: v.id("memories") },
  handler: async (ctx, { id }) => {
    const userId = await requireUserId(ctx);
    const row = await ctx.db.get(id);
    if (!row || row.userId !== userId) throw new Error("Memory not found");
    await ctx.db.delete(id);
    return null;
  },
});

/** Wipe every memory for the signed-in user. */
export const clearMemories = mutation({
  args: {},
  handler: async (ctx) => {
    const userId = await requireUserId(ctx);
    const rows = await ctx.db
      .query("memories")
      .withIndex("by_user", (q) => q.eq("userId", userId))
      .collect();
    await Promise.all(rows.map((row) => ctx.db.delete(row._id)));
    return null;
  },
});
