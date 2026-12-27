/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { expect, test } from "vitest";

import { api } from "../_generated/api";
import schema from "../schema";
import { ALL_MODULES, MODULE_KEYS, moduleLabels, type ModuleKey } from "./registry";

/* The list is what the server enforces, so every module in it must be one an
   admin can switch, on its own, with a refusal that names it. */

const modules = import.meta.glob("/convex/**/*.ts");

const REFUSAL: Record<ModuleKey, string> = {
  orders: "Your access to Orders is turned off in this workspace. Ask a workspace admin to turn it on.",
  requests: "Your access to Service requests is turned off in this workspace. Ask a workspace admin to turn it on.",
};

test.each(MODULE_KEYS)("an admin can turn off %s alone for a member, and turn it back on", async (module) => {
  const t = convexTest(schema, modules);
  const as = (subject: string) =>
    t.withIdentity({ subject, issuer: "https://test.fes.ai", tokenIdentifier: `https://test.fes.ai|${subject}` });
  const { workspaceId, membershipId } = await t.run(async (ctx) => {
    const now = Date.now();
    const workspaceId = await ctx.db.insert("workspaces", { name: "Acme", ownerUserId: "owner", createdAt: now });
    const seat = (userId: string, role: "owner" | "member") =>
      ctx.db.insert("memberships", {
        workspaceId, userId, email: `${userId}@example.com`, role, status: "active", createdAt: now, updatedAt: now,
      });
    await seat("owner", "owner");
    return { workspaceId, membershipId: await seat("alice", "member") };
  });
  const turn = (enabled: boolean) =>
    as("owner").mutation(api.workspaceModules.setMember, {
      expectedWorkspaceId: workspaceId, expectedActorUserId: "owner",
      targetMembershipId: membershipId, targetUserId: "alice", module, enabled,
    });

  await turn(false);
  expect(await as("alice").query(api.workspaceModules.mine, {})).toMatchObject({ ...ALL_MODULES, [module]: false });
  const page = { workspaceId, expectedActorUserId: "alice", paginationOpts: { numItems: 1, cursor: null } };
  const open: Record<ModuleKey, () => Promise<unknown>> = {
    orders: () => as("alice").query(api.procurement.overview, {}),
    requests: () => as("alice").query(api.serviceRequests.requests.listPage, page),
  };
  await expect(open[module]()).rejects.toMatchObject({ data: { code: "MODULE_DISABLED", module, message: REFUSAL[module] } });

  await turn(true);
  expect(await as("alice").query(api.workspaceModules.mine, {})).toMatchObject(ALL_MODULES);
  await open[module]();
});

test("module names read as a sentence", () => {
  expect(moduleLabels([])).toBe("");
  expect(moduleLabels(["orders"])).toBe("Orders");
  expect(moduleLabels(["orders", "requests"])).toBe("Orders and Service requests");
  expect(moduleLabels(["orders", "requests", "orders"])).toBe("Orders, Service requests and Orders");
});
