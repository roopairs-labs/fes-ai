import { v } from "convex/values";

import { internal } from "../_generated/api";
import { httpAction as publicHttpAction, internalMutation } from "../_generated/server";
import { siteUrl } from "../site";
import { hostApps } from "./config";
import { checkNotice } from "./notice";
import { countRefusal } from "./refusals";
import { companyState } from "./sessionState";

/* Where a host app's server says whether AI is on or off in a company. "off"
   ends the sessions its passes opened there. "on" gives the open ones more time.
   The newest `at` counts, and off wins a tie, so a notice may come twice, late or
   out of order. */

const MAX_BODY_BYTES = 8_192;
const STATUS = { taken: 200, off: 404, refused: 401, "too many": 429 } as const;

/** POST with the signed notice as the whole body. */
export const receiveNotice = publicHttpAction(async (ctx, request) => {
  const tooLong = Number(request.headers.get("content-length") ?? 0) > MAX_BODY_BYTES;
  const notice = tooLong ? "" : (await request.text()).trim();
  const status = await ctx.runMutation(internal.hostApps.notices.take, { notice });
  return Response.json({ ok: status === "taken" }, { status: STATUS[status], headers: { "Cache-Control": "no-store" } });
});

export const take = internalMutation({
  args: { notice: v.string() },
  returns: v.union(v.literal("taken"), v.literal("off"), v.literal("refused"), v.literal("too many")),
  handler: async (ctx, { notice }) => {
    const apps = hostApps();
    if (apps.length === 0) return "off";
    const now = Date.now();
    const checked = await checkNotice(notice, { apps, audience: siteUrl(), now });
    if (!checked.ok) {
      const counted = await countRefusal(ctx, { issuer: checked.issuer, why: `notice: ${checked.why}`, now });
      return counted ? "refused" : "too many";
    }

    const { app, company, ai, at } = checked;
    const which = { issuer: app.issuer, company };
    const state = await companyState(ctx, which);
    if (ai === "off") {
      if (at <= (state?.offAt ?? 0)) return "taken";
      if (state) await ctx.db.patch(state._id, { offAt: at });
      else await ctx.db.insert("hostCompanies", { ...which, offAt: at });
      await ctx.scheduler.runAfter(0, internal.hostApps.endings.endCompany, { ...which, madeUntil: at, cursor: null });
      return "taken";
    }

    if (at <= Math.max(state?.onAt ?? 0, state?.offAt ?? 0)) return "taken";
    /* A host app may send this for every company it has. Only one with someone
       here needs a write. */
    const open = await ctx.db
      .query("hostSessions")
      .withIndex("by_issuer_and_company_and_endedAt", (q) =>
        q.eq("issuer", which.issuer).eq("company", company).eq("endedAt", undefined),
      )
      .first();
    if (!open) return "taken";
    if (state) await ctx.db.patch(state._id, { onAt: at });
    else await ctx.db.insert("hostCompanies", { ...which, onAt: at });
    return "taken";
  },
});
