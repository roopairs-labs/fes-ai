import { ConvexError } from "convex/values";

import type { ActionCtx, MutationCtx, QueryCtx } from "./_generated/server";

/* Who is an admin, apart from admin.ts. That file loads the billing client,
   and nearly every read of a chat passes through a file that asks this. */

type AnyCtx = QueryCtx | MutationCtx | ActionCtx;

// The admin role is delivered via a Clerk custom-metadata claim surfaced into
// the Convex JWT. Configure the Clerk "convex" JWT template to add a claim
// `"role": "{{user.public_metadata.role}}"`, then set publicMetadata.role to
// "admin" on the admin user. We read it defensively from a few shapes in case
// the claim is delivered nested.
function extractRole(identity: Record<string, unknown>): string | undefined {
  const direct = identity.role;
  if (typeof direct === "string") return direct;
  const meta =
    (identity.publicMetadata as Record<string, unknown> | undefined) ??
    (identity.public_metadata as Record<string, unknown> | undefined) ??
    (identity.metadata as Record<string, unknown> | undefined);
  if (meta && typeof meta.role === "string") return meta.role;
  return undefined;
}

export async function isAdminIdentity(ctx: AnyCtx): Promise<boolean> {
  const identity = await ctx.auth.getUserIdentity();
  if (!identity) return false;
  return extractRole(identity as unknown as Record<string, unknown>) === "admin";
}

/**
 * Throws unless the caller is an authenticated admin. Every admin query,
 * mutation, and action calls this — the client-side gate is convenience only.
 * Also used by the console's approvals flow (see convex/integrations.ts).
 */
export async function requireAdmin(ctx: AnyCtx): Promise<void> {
  if (!(await isAdminIdentity(ctx))) {
    throw new ConvexError("Admin access required");
  }
}
