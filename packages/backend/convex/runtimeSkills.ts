import type { Doc, Id } from "./_generated/dataModel";
import type { QueryCtx } from "./_generated/server";
import { isApproved } from "./integrationListing";

/* The skills a chat turn can use. Apart from skillStore.ts, which loads the
   billing client for its paid-plan check. */

// Installs are uncapped, so list queries need their own explicit bound.
export const MAX_LISTED_INSTALLS = 500;

/** Listable = approved by an admin and switched on by its developer. */
export function isListable(row: Doc<"skills">): boolean {
  return isApproved(row) && row.enabled;
}

/**
 * The user's enabled skills for a chat turn: name + description (plus the
 * install/listing ids so callers can flag @mentioned ones), for the system
 * prompt's "Installed skills" list. The text stays out — the model pulls it
 * on demand via load_skill, and getRequestForStream inlines it only for
 * mentioned skills. A plain helper (not a Convex function) so
 * getRequestForStream can fold it into its single query.
 */
type RuntimeSkill = {
  installId: Id<"skillInstalls">;
  skillId: Id<"skills">;
  name: string;
  description: string | undefined;
};

export async function listRuntimeSkills(
  ctx: QueryCtx,
  userId: string,
): Promise<RuntimeSkill[]> {
  const installs = await ctx.db
    .query("skillInstalls")
    .withIndex("by_user", (q) => q.eq("userId", userId))
    .take(MAX_LISTED_INSTALLS);
  const skills = (
    await Promise.all(
      installs
        .filter((install) => install.enabled)
        .map(async (install) => {
          const listing = await ctx.db.get(install.skillId);
          if (!listing || !isListable(listing)) return null;
          return {
            installId: install._id,
            skillId: install.skillId,
            name: listing.name,
            description: listing.description,
          };
        }),
    )
  ).filter((skill): skill is RuntimeSkill => skill !== null);
  skills.sort((a, b) => a.name.localeCompare(b.name));
  return skills;
}
