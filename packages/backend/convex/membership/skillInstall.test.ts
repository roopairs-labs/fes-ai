/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { api } from "../_generated/api";
import schema from "../schema";

/* Installing a skill from the store is an action: the guarded builder
   checks the seat, then the action waits on Autumn for the plan before an
   internal mutation writes the install. A member removed during that wait
   must not get the install row, so the write re-reads the seat in its own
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
    const listing = await ctx.db.insert("skills", {
      userId: "dev",
      name: "Refrigerant math",
      instructions: "Show your work.",
      enabled: true,
      status: "approved",
      createdAt: now,
      updatedAt: now,
    });
    return { seat, listing };
  });
}

type Listing = Awaited<ReturnType<typeof seed>>["listing"];

const install = (t: T, subject: string, id: Listing) =>
  t.withIdentity({ subject }).action(api.skillStore.install, { id });

async function installedListings(t: T, userId: string) {
  const rows = await t.run(async (ctx) => await ctx.db.query("skillInstalls").collect());
  return rows.filter((row) => row.userId === userId).map((row) => row.skillId);
}

async function memberships(t: T) {
  return await t.run(async (ctx) => await ctx.db.query("memberships").collect());
}

beforeEach(() => {
  vi.stubEnv("FES_ACCESS_MODE", "invite_only");
  vi.stubEnv("FES_PLATFORM_ADMIN_USER_IDS", "user_david");
  vi.stubEnv("AUTUMN_SECRET_KEY", "test-only-not-a-key");
  vi.stubEnv("FES_WORKSPACE_BILLING", "on");
  vi.stubEnv("FES_GATE_SKILLS", "on");
  vi.stubGlobal("fetch", () => Promise.reject(new Error("no network in tests")));
  plan.duringCheck = null;
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("skillStore install", () => {
  test("a member removed while the plan check is in flight gets no install", async () => {
    const t = setup();
    const { seat, listing } = await seed(t);
    plan.duringCheck = async () => {
      await t.run(async (ctx) => {
        await ctx.db.patch(seat, { status: "removed", updatedAt: Date.now() });
      });
    };
    const before = await t.run(async (ctx) => await ctx.db.get(seat));

    const denied = await code(install(t, "bob", listing));

    expect(denied).toBe("NOT_A_MEMBER");
    expect(await installedListings(t, "bob")).toEqual([]);
    expect(await memberships(t)).toEqual([{ ...before, status: "removed", updatedAt: expect.any(Number) }]);
  });

  test("an active member installs, and no seat is written", async () => {
    const t = setup();
    const { listing } = await seed(t);
    const seatsBefore = await memberships(t);

    await install(t, "bob", listing);

    expect(await installedListings(t, "bob")).toEqual([listing]);
    expect(await memberships(t)).toEqual(seatsBefore);
  });

  test("public mode without billing still lets any signed-in user install without a seat", async () => {
    vi.stubEnv("FES_ACCESS_MODE", "public");
    vi.stubEnv("AUTUMN_SECRET_KEY", "");
    const t = setup();
    const { listing } = await seed(t);
    const seatsBefore = await memberships(t);

    await install(t, "carol", listing);

    expect(await installedListings(t, "carol")).toEqual([listing]);
    expect(await memberships(t)).toEqual(seatsBefore);
  });

  test("public mode with billing cannot inherit a plan without a workspace seat", async () => {
    vi.stubEnv("FES_ACCESS_MODE", "public");
    const t = setup();
    const { listing } = await seed(t);
    expect(await code(install(t, "carol", listing))).toBe("UNCODED: Skills are a paid feature.");
    expect(await installedListings(t, "carol")).toEqual([]);
  });
});
