import type { Doc, Id } from "./_generated/dataModel";
import type { QueryCtx } from "./_generated/server";

/** Rows written before the approval workflow existed count as approved. */
export function isApproved(row: Doc<"integrations"> | Doc<"skills">): boolean {
  return (row.status ?? "approved") === "approved";
}

/**
 * The store listing behind an install, as the person who installed it may see
 * it. It counts as missing while its wording waits for an admin.
 */
export async function reviewedListing(
  ctx: QueryCtx,
  id: Id<"integrations"> | undefined,
): Promise<Doc<"integrations"> | null> {
  const row = id ? await ctx.db.get(id) : null;
  return row && isApproved(row) ? row : null;
}
