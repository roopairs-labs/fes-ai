import { convexTest } from "convex-test";

import { api } from "../_generated/api";
import type { Role } from "../membership/permissions";
import schema from "../schema";
import { accessToken } from "./chatgpt.fixtures";
import type { AiPlanProvider } from "./tables";
import { sealTokens } from "./vault";

/* People in a workspace with plans and keys of their own, for the tests of
   what turns those off. */

export const setup = () => convexTest(schema, import.meta.glob("/convex/**/*.ts"));
export type T = ReturnType<typeof setup>;

export const as = (t: T, subject: string) =>
  t.withIdentity({ subject, issuer: "https://test.fes.ai", tokenIdentifier: `https://test.fes.ai|${subject}` });

export const workspace = (t: T, people: Record<string, Role>) =>
  t.run(async (ctx) => {
    const workspaceId = await ctx.db.insert("workspaces", {
      name: "Acme",
      ownerUserId: Object.keys(people)[0]!,
      createdAt: 0,
      kind: "company",
    });
    for (const [userId, role] of Object.entries(people)) {
      await ctx.db.insert("memberships", {
        workspaceId, userId, email: `${userId}@acme.test`, role, status: "active", createdAt: 0, updatedAt: 0,
      });
    }
    return workspaceId;
  });

export async function connectPlan(t: T, userId: string, provider: AiPlanProvider = "chatgpt") {
  const sealed = await sealTokens({ userId, provider }, {
    accessToken: accessToken(userId),
    refreshToken: "secret-refresh",
    expiresAt: Date.now() + 3_600_000,
  });
  return await t.run((ctx) =>
    ctx.db.insert("aiPlanConnections", {
      userId,
      provider,
      state: { kind: "connected", ...sealed },
      models: { list: [{ id: "gpt-5.5", name: "GPT-5.5", vision: true, reasoning: true }], checkedAt: Date.now() },
      createdAt: 0,
    }),
  );
}

export const setOwnConnections = async (t: T, who: string, allowed: boolean) => {
  const seat = await t.run((ctx) =>
    ctx.db.query("memberships").withIndex("by_user", (q) => q.eq("userId", who)).first(),
  );
  await as(t, who).mutation(api.membership.workspaceSettings.setOwnConnections, {
    expectedWorkspaceId: seat!.workspaceId,
    allowed,
  });
};
