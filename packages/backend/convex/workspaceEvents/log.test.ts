import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { api } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { as, code, seedAcme, seedWorkspace, setup, type T } from "../membership/invites.fixtures";
import { LOG_PAGE_MAX } from "./log";

/* Ann owns Acme HVAC, Bob is an admin and Cat a member. */

const page = (t: T, viewer: string, numItems = 20, cursor: string | null = null) =>
  as(t, viewer).query(api.workspaceEvents.log.list, { paginationOpts: { numItems, cursor } });

/** Rows as they are stored, one a second. */
const renames = (t: T, workspaceId: Id<"workspaces">, count: number) =>
  t.run(async (ctx) => {
    for (let i = 1; i <= count; i += 1) {
      await ctx.db.insert("workspaceEvents", {
        workspaceId, at: i * 1000, actorUserId: "ann", actorName: "Ann",
        event: { kind: "workspace_renamed", from: `Name ${i - 1}`, to: `Name ${i}` },
      });
    }
  });

beforeEach(() => vi.stubEnv("FES_ACCESS_MODE", "invite_only"));
afterEach(() => vi.unstubAllEnvs());

describe("reading the audit log", () => {
  test("owners and admins see the newest change first, with who made it", async () => {
    const t = setup();
    const { workspaceId, seats } = await seedAcme(t);
    await as(t, "ann").mutation(api.membership.members.setRole, { membershipId: seats.cat!, role: "admin" });
    await as(t, "bob").mutation(api.membership.workspaceSettings.rename, {
      expectedWorkspaceId: workspaceId, name: "Acme Cooling",
    });

    for (const viewer of ["ann", "bob"]) {
      const { page: lines, isDone } = await page(t, viewer);
      expect(lines.map(({ by, event }) => ({ by, event }))).toEqual([
        {
          by: { userId: "bob", name: "bob@acme.test" },
          event: { kind: "workspace_renamed", from: "Acme HVAC", to: "Acme Cooling" },
        },
        {
          by: { userId: "ann", name: "ann@acme.test" },
          event: { kind: "role_changed", userId: "cat", name: "cat@acme.test", from: "member", to: "admin" },
        },
      ]);
      expect(lines[0]!.at).toBeGreaterThanOrEqual(lines[1]!.at);
      expect(isDone).toBe(true);
    }
  });

  test("a member can't read it, nor can an admin who is made a member or removed", async () => {
    const t = setup();
    const { seats } = await seedAcme(t);
    expect(await code(page(t, "cat"))).toBe("FORBIDDEN");

    expect((await page(t, "bob")).page).toEqual([]);
    await as(t, "ann").mutation(api.membership.members.setRole, { membershipId: seats.bob!, role: "member" });
    expect(await code(page(t, "bob"))).toBe("FORBIDDEN");
    await as(t, "ann").mutation(api.membership.members.remove, { membershipId: seats.bob! });
    expect(await code(page(t, "bob"))).toBe("NOT_A_MEMBER");
  });

  test("each workspace has its own", async () => {
    const t = setup();
    const acme = await seedAcme(t);
    const beta = await seedWorkspace(t, "Beta Kitchens", [["gus", "owner"]]);
    await renames(t, acme.workspaceId, 2);
    await renames(t, beta.workspaceId, 1);
    expect((await page(t, "ann")).page).toHaveLength(2);
    expect((await page(t, "gus")).page).toHaveLength(1);
  });

  test("a change FES AI made itself has nobody next to it", async () => {
    const t = setup();
    const { workspaceId } = await seedAcme(t);
    const event = { kind: "member_removed" as const, userId: "cat", name: "Cat", role: "member" as const };
    await t.run((ctx) => ctx.db.insert("workspaceEvents", { workspaceId, at: 1, event }));
    expect((await page(t, "ann")).page).toMatchObject([{ at: 1, by: null, event }]);
  });

  test("a page has a limit, and the next one goes on where it stopped", async () => {
    const t = setup();
    const { workspaceId } = await seedAcme(t);
    await renames(t, workspaceId, LOG_PAGE_MAX + 30);

    const first = await page(t, "ann", 1_000_000);
    expect(first.page).toHaveLength(LOG_PAGE_MAX);
    expect(first.isDone).toBe(false);
    const rest = await page(t, "ann", 1_000_000, first.continueCursor);
    expect(rest.isDone).toBe(true);
    expect([...first.page, ...rest.page].map(({ at }) => at / 1000)).toEqual(
      Array.from({ length: LOG_PAGE_MAX + 30 }, (_, i) => LOG_PAGE_MAX + 30 - i),
    );
    expect((await page(t, "ann", 0)).page).toHaveLength(1);
  });
});
