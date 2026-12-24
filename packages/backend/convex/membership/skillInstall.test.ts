/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { api } from "../_generated/api";
import schema from "../schema";

/* Store installs (skills and integrations) are actions: the guarded builder
   checks the seat, then the action waits on Autumn for the plan before an
   internal mutation writes the install. A member removed during that wait
   must not get the install row, so each write re-reads the seat in its own
   transaction. */

const modules = import.meta.glob("/convex/**/*.ts");

// Autumn is the only outside call. The mock answers "paid" and runs whatever
// the test queues for the moment the plan check is in flight.
const plan = vi.hoisted(() => ({ duringCheck: null as null | (() => Promise<void>) }));
vi.mock("autumn-js", () => ({
  Autumn: class {
    async check() {
      await plan.duringCheck?.();
      return { data: { allowed: true }, error: null };
    }
  },
}));

function setup() {
  return convexTest(schema, modules);
}
type T = ReturnType<typeof setup>;
type Listings = Awaited<ReturnType<typeof seed>>;

async function code(promise: Promise<unknown>): Promise<string | undefined> {
  try {
    await promise;
  } catch (error) {
    return (error as { data?: { code?: string } }).data?.code ?? `UNCODED: ${(error as Error).message}`;
  }
  return undefined;
}

async function seed(t: T) {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const workspaceId = await ctx.db.insert("workspaces", {
      name: "Acme HVAC",
      ownerUserId: "bob",
      createdAt: now,
      kind: "company",
    });
    const seat = await ctx.db.insert("memberships", {
      workspaceId,
      userId: "bob",
      email: "bob@acme.test",
      role: "member",
      status: "active",
      createdAt: now,
      updatedAt: now,
    });
    const skillId = await ctx.db.insert("skills", {
      userId: "dev",
      name: "Refrigerant math",
      instructions: "Show your work.",
      enabled: true,
      status: "approved",
      createdAt: now,
      updatedAt: now,
    });
    // No auth and no Composio, so installing writes a row and connects nothing.
    const integrationId = await ctx.db.insert("integrations", {
      userId: "dev",
      name: "Parts lookup",
      mcpUrl: "https://mcp.parts.test/mcp",
      authMode: "none",
      enabled: true,
      status: "approved",
      createdAt: now,
      updatedAt: now,
    });
    return { seat, skillId, integrationId };
  });
}

async function memberships(t: T) {
  return await t.run(async (ctx) => await ctx.db.query("memberships").collect());
}

const stores = [
  {
    store: "skillStore",
    install: (t: T, subject: string, ids: Listings) =>
      t.withIdentity({ subject }).action(api.skillStore.install, { id: ids.skillId }),
    installedListings: (t: T, userId: string) =>
      t.run(async (ctx) =>
        (await ctx.db.query("skillInstalls").collect())
          .filter((row) => row.userId === userId)
          .map((row) => row.skillId as string),
      ),
    listing: (ids: Listings) => ids.skillId as string,
  },
  {
    store: "integrationStore",
    install: (t: T, subject: string, ids: Listings) =>
      t.withIdentity({ subject }).action(api.integrationStore.install, { id: ids.integrationId }),
    installedListings: (t: T, userId: string) =>
      t.run(async (ctx) =>
        (await ctx.db.query("mcpServers").collect())
          .filter((row) => row.userId === userId)
          .map((row) => row.integrationId as string),
      ),
    listing: (ids: Listings) => ids.integrationId as string,
  },
];

beforeEach(() => {
  vi.stubEnv("FES_ACCESS_MODE", "invite_only");
  vi.stubEnv("FES_PLATFORM_ADMIN_USER_IDS", "user_david");
  vi.stubEnv("AUTUMN_SECRET_KEY", "test-only-not-a-key");
  vi.stubGlobal("fetch", () => Promise.reject(new Error("no network in tests")));
  plan.duringCheck = null;
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe.each(stores)("$store install", ({ install, installedListings, listing }) => {
  test("a member removed while the plan check is in flight gets no install", async () => {
    const t = setup();
    const ids = await seed(t);
    plan.duringCheck = async () => {
      await t.run(async (ctx) => {
        await ctx.db.patch(ids.seat, { status: "removed", updatedAt: Date.now() });
      });
    };
    const before = await t.run(async (ctx) => await ctx.db.get(ids.seat));

    const denied = await code(install(t, "bob", ids));

    expect(denied).toBe("NOT_A_MEMBER");
    expect(await installedListings(t, "bob")).toEqual([]);
    expect(await memberships(t)).toEqual([{ ...before, status: "removed", updatedAt: expect.any(Number) }]);
  });

  test("an active member installs, and no seat is written", async () => {
    const t = setup();
    const ids = await seed(t);
    const seatsBefore = await memberships(t);

    await install(t, "bob", ids);

    expect(await installedListings(t, "bob")).toEqual([listing(ids)]);
    expect(await memberships(t)).toEqual(seatsBefore);
  });

  test("public mode still lets any signed-in user install without a seat", async () => {
    vi.stubEnv("FES_ACCESS_MODE", "public");
    const t = setup();
    const ids = await seed(t);
    const seatsBefore = await memberships(t);

    await install(t, "carol", ids);

    expect(await installedListings(t, "carol")).toEqual([listing(ids)]);
    expect(await memberships(t)).toEqual(seatsBefore);
  });
});
