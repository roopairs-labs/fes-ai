import { ConvexError, v } from "convex/values";

import { action } from "../_generated/server";
import { createFesClient, FesDirectoryError, fesConfigFromEnv } from "./client";
import type { FesToolOutput } from "./schemas";
import { SLUG_MAX_LENGTH } from "./tools";

export type CompanyProfileResult =
  | { ok: true; profile: FesToolOutput<"get_company"> }
  | { ok: false; error: string };

/* The company side panel opened from a listing card loads the profile here
   (a card only carries the summary). Signed-in users only; read-only. */
export const getCompany = action({
  args: { slug: v.string() },
  handler: async (ctx, { slug }): Promise<CompanyProfileResult> => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) throw new ConvexError("Not authenticated");

    const config = fesConfigFromEnv();
    if (!config) {
      return {
        ok: false,
        error: "FES Directory isn't connected on this deployment yet.",
      };
    }
    try {
      const profile = await createFesClient(config).call("get_company", {
        slug: slug.slice(0, SLUG_MAX_LENGTH),
      });
      return { ok: true, profile };
    } catch (error) {
      return {
        ok: false,
        error:
          error instanceof FesDirectoryError
            ? error.message
            : "Couldn't load this company from FES Directory.",
      };
    }
  },
});
