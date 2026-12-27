/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { api } from "../_generated/api";
import { accept, as, code, invite, me, mirror, seedAcme, seedWorkspace, setup, takeOffer, type T } from "./invites.fixtures";

/* A name is someone's own words, shown next to addresses and inside our own
   sentences. So it's one line, without the marks that set which way text runs. */

const { requestAccess, listRequests, decideRequest } = api.membership.access;
const STAFF = "user_david";
const MARK = "\u202E";

const picker = async (t: T) =>
  (
    await as(t, STAFF).query(api.membership.admin.listWorkspacesPage, {
      paginationOpts: { numItems: 50, cursor: null },
    })
  ).page.map((workspace) => workspace.name);

beforeEach(() => {
  vi.stubEnv("FES_ACCESS_MODE", "invite_only");
  vi.stubEnv("FES_PLATFORM_ADMIN_USER_IDS", STAFF);
});
afterEach(() => vi.unstubAllEnvs());

describe("one plain line is kept of", () => {
  test("what someone types to ask for access", async () => {
    const t = setup();
    await mirror(t, "dee", "dee@diner.test");
    const dee = as(t, "dee");
    expect(await code(dee.mutation(requestAccess, { name: MARK }))).toBe("INVALID_INPUT");

    await dee.mutation(requestAccess, {
      name: `Dee\n Ortiz ${MARK}`,
      company: `${MARK}Dee's Diner`,
      role: `Owner${MARK}`,
      note: `We run ${MARK}two kitchens.`,
    });
    const [request] = await as(t, STAFF).query(listRequests, { status: "pending" });
    expect(request).toMatchObject({
      name: "Dee Ortiz",
      company: "Dee's Diner",
      role: "Owner",
      note: "We run two kitchens.",
    });

    // One saved before names were cleaned is cleaned when it's read.
    await t.run((ctx) => ctx.db.patch(request!.requestId, { name: `Dee ${MARK}Ortiz` }));
    expect(await as(t, STAFF).query(listRequests, { status: "pending" })).toMatchObject([{ name: "Dee Ortiz" }]);
  });

  test("a workspace's name, new, renamed or from before", async () => {
    const t = setup();
    await seedWorkspace(t, `Acme HVAC ${MARK}`, [["ann", "owner"]]);
    expect(await picker(t)).toEqual(["Acme HVAC"]);

    await mirror(t, "dee", "dee@diner.test");
    const { requestId } = await as(t, "dee").mutation(requestAccess, { name: "Dee" });
    const { workspaceId } = await as(t, STAFF).mutation(decideRequest, {
      requestId,
      decision: "approve",
      placement: { kind: "new_workspace", name: `Dee's ${MARK}Diner` },
    });
    await takeOffer(t, "dee");
    expect((await me(t, "dee")).member?.workspaceName).toBe("Dee's Diner");

    await as(t, "dee").mutation(api.membership.workspaceSettings.rename, {
      expectedWorkspaceId: workspaceId!,
      name: `Dee's Kitchen${MARK}`,
    });
    expect((await me(t, "dee")).member?.workspaceName).toBe("Dee's Kitchen");
  });

  test("the name on someone's account, on the Team page, their invites and the audit log", async () => {
    const t = setup();
    const { workspaceId } = await seedAcme(t);
    await mirror(t, "ann", "ann@acme.test", `Ann ${MARK}Lee`);
    await mirror(t, "dee", "dee@acme.test", `Dee Ortiz${MARK}`);
    const { inviteId } = await invite(t, "ann");
    expect((await me(t, "dee")).invites).toMatchObject([{ inviterName: "Ann Lee" }]);

    await accept(t, "dee", { inviteId });
    const team = await as(t, "ann").query(api.membership.members.list, {});
    expect(team.map((row) => row.name)).toEqual(["Ann Lee", null, null, "Dee Ortiz"]);
    const log = await t.run((ctx) =>
      ctx.db
        .query("workspaceEvents")
        .withIndex("by_workspaceId_and_at", (q) => q.eq("workspaceId", workspaceId))
        .collect(),
    );
    expect(log).toMatchObject([
      { actorName: "Ann Lee", event: { kind: "invite_sent" } },
      { actorName: "Dee Ortiz", event: { kind: "member_joined", name: "Dee Ortiz" } },
    ]);
  });
});
