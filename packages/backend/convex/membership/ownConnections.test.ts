import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { api } from "../_generated/api";
import { as, setOwnConnections, setup, workspace, type T } from "../aiPlans/controls.fixtures";
import { stubPlanEnv } from "../aiPlans/standIn.fixtures";

/* The workspace's setting for people's own plans and keys. */

const read = (t: T, who: string) => as(t, who).query(api.membership.workspaceSettings.ownConnections, {});
const events = (t: T) =>
  t.run(async (ctx) =>
    (await ctx.db.query("workspaceEvents").collect()).map(({ actorUserId, event }) => ({ by: actorUserId, ...event })),
  );

beforeEach(() => {
  vi.stubEnv("FES_ACCESS_MODE", "invite_only");
  stubPlanEnv("chatgpt");
});
afterEach(() => vi.unstubAllEnvs());

describe("members connecting their own plans and keys", () => {
  test("is allowed until an owner or admin says otherwise, and each change is logged once", async () => {
    const t = setup();
    await workspace(t, { ann: "owner", abe: "admin", mia: "member" });
    expect(await read(t, "ann")).toEqual({ allowed: true });
    await setOwnConnections(t, "ann", true);
    await setOwnConnections(t, "ann", false);
    await setOwnConnections(t, "abe", false);
    expect(await read(t, "abe")).toEqual({ allowed: false });
    await setOwnConnections(t, "abe", true);
    expect(await events(t)).toEqual([
      { by: "ann", kind: "own_connections_switched", on: false },
      { by: "abe", kind: "own_connections_switched", on: true },
    ]);
  });

  test("members can't change or read it", async () => {
    const t = setup();
    await workspace(t, { ann: "owner", mia: "member" });
    await expect(setOwnConnections(t, "mia", false)).rejects.toThrow("permission");
    await expect(read(t, "mia")).rejects.toThrow("permission");
  });

  test("another workspace's id changes neither", async () => {
    const t = setup();
    const acme = await workspace(t, { ann: "owner" });
    await workspace(t, { zoe: "owner" });
    await expect(
      as(t, "zoe").mutation(api.membership.workspaceSettings.setOwnConnections, {
        expectedWorkspaceId: acme,
        allowed: false,
      }),
    ).rejects.toThrow("Your workspace changed");
    expect(await read(t, "ann")).toEqual({ allowed: true });
    expect(await read(t, "zoe")).toEqual({ allowed: true });
  });

  test("isn't offered while plans and own keys are switched off", async () => {
    const t = setup();
    await workspace(t, { ann: "owner" });
    vi.stubEnv("FES_AI_PLANS", "");
    vi.stubEnv("FES_OWN_KEYS", "");
    expect(await read(t, "ann")).toBeNull();
  });
});
