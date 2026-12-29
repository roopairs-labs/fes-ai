import { describe, expect, test } from "bun:test";

import { api } from "../../convex/_generated/api";
import { workspaceBillingTarget } from "../../convex/billing/workspace";
import { as, attempt, newBackend, PEOPLE, requestsSent, useAuthzEnv } from "./lib/backend";
import { seedWorld } from "./lib/world";

describe("workspace billing authorization", () => {
  useAuthzEnv("invite_only");

  test("a seat can read its own workspace, not another actor or a former workspace", async () => {
    const t = newBackend();
    const { acme, beta } = await seedWorld(t);
    const view = (actor: "owner" | "member" | "outsider" | "removed", expectedSubject = PEOPLE[actor].subject) =>
      as(t, actor).query(api.billing.workspace.view, { expectedSubject });

    expect(await view("owner")).toMatchObject({ workspaceId: acme, canManage: true });
    expect(await view("member")).toMatchObject({ workspaceId: acme, canManage: false });
    expect(await view("outsider")).toMatchObject({ workspaceId: beta, canManage: true });
    expect(await view("outsider", PEOPLE.owner.subject)).toBeNull();
    expect(await view("removed")).toBeNull();
  });

  test.each([
    ["checkout", api.autumn.checkout],
    ["attach", api.autumn.attach],
  ] as const)("%s reaches the provider only for a manager of the current workspace", async (_, action) => {
    const t = newBackend();
    const { acme, beta } = await seedWorld(t);
    const args = { expectedWorkspaceId: acme, productId: "mini" };

    expect(await attempt(() => as(t, "member").action(action, args))).toMatchObject({
      kind: "error", message: "BILLING_MANAGER_REQUIRED",
    });
    expect(await attempt(() => as(t, "outsider").action(action, args))).toMatchObject({
      kind: "error", message: "BILLING_WORKSPACE_CHANGED",
    });
    expect(await attempt(() => as(t, "owner").action(action, { productId: "mini" }))).toMatchObject({
      kind: "error", message: "BILLING_WORKSPACE_REQUIRED",
    });
    expect(requestsSent()).toEqual([]);

    await attempt(() => as(t, "admin").action(action, args));
    const requests = JSON.stringify(requestsSent());
    expect(requests).toContain(workspaceBillingTarget(acme).customerId);
    expect(requests).not.toContain(workspaceBillingTarget(beta).customerId);
  });
});
