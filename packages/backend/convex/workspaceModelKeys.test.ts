/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import type { ActionCtx } from "./_generated/server";
import schema from "./schema";
import { resolveWorkspaceModelKey } from "./workspaceModelKeys/resolve";
import { openWorkspaceKey, sealWorkspaceKey } from "./workspaceModelKeys/vault";

const modules = import.meta.glob("./**/*.ts");
type T = ReturnType<typeof convexTest>;

const KEY = "sk-or-" + "v1-company-0001";
const OTHER = "sk-or-" + "v1-company-0002";
const ISSUER = "https://test.fes.ai";

function randomKeyB64(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...bytes));
}

function who(subject: string) {
  return { subject, issuer: ISSUER, tokenIdentifier: `${ISSUER}|${subject}` };
}

function openRouterSays(answer: "valid" | "invalid" | "down") {
  const fetch = vi.fn(async () => {
    if (answer === "down") throw new TypeError("network down");
    return answer === "valid"
      ? Response.json({ data: { label: "sk-or-...0001" } })
      : new Response("unauthorized", { status: 401 });
  });
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

function actionCtx(t: T): ActionCtx {
  return { runQuery: t.query, runMutation: t.mutation } as unknown as ActionCtx;
}

async function workspace(t: T, name: string, ownerUserId: string) {
  return t.run((ctx) =>
    ctx.db.insert("workspaces", { name, ownerUserId, createdAt: 1, kind: "company" }),
  );
}

async function seat(
  t: T,
  workspaceId: Id<"workspaces">,
  userId: string,
  role: "owner" | "admin" | "member",
  status: "active" | "removed" = "active",
) {
  return t.run((ctx) =>
    ctx.db.insert("memberships", {
      workspaceId,
      userId,
      email: `${userId}@acme.test`,
      name: userId,
      role,
      status,
      createdAt: 1,
      updatedAt: 1,
    }),
  );
}

async function mirror(t: T, subject: string, name: string) {
  await t.run((ctx) =>
    ctx.db.insert("clerkUsers", {
      subject,
      name,
      primaryEmail: `${subject}@acme.test`,
      primaryEmailVerified: true,
      eventAt: 1,
      updatedAt: 1,
    }),
  );
}

function lines(t: T, workspaceId: Id<"workspaces">) {
  return t.run(async (ctx) =>
    (await ctx.db.query("workspaceEvents").collect()).filter((row) => row.workspaceId === workspaceId),
  );
}

function rows(t: T) {
  return t.run((ctx) => ctx.db.query("workspaceModelKeys").collect());
}

beforeEach(() => {
  vi.stubEnv("FES_ACCESS_MODE", "invite_only");
  vi.stubEnv("FES_COMPANY_KEY", "on");
  vi.stubEnv("MODEL_KEY_ENCRYPTION_KEY", randomKeyB64());
  vi.stubEnv("OPENROUTER_API_KEY", "");
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("a cipher bound to its workspace", () => {
  test("a copied row does not open as another workspace's key", async () => {
    const cipher = await sealWorkspaceKey("workspace-a", "openrouter", KEY);
    expect(cipher).not.toContain(KEY);
    expect(await openWorkspaceKey("workspace-a", "openrouter", cipher)).toBe(KEY);
    await expect(openWorkspaceKey("workspace-b", "openrouter", cipher)).rejects.toThrow();
    await expect(openWorkspaceKey("workspace-a", "openrouter", cipher + "x")).rejects.toThrow();
  });
});

describe("saving a workspace key", () => {
  test("the key never comes back to an admin, and the change is recorded", async () => {
    openRouterSays("valid");
    const t = convexTest(schema, modules);
    const acme = await workspace(t, "Acme", "ann");
    await seat(t, acme, "ann", "owner");
    await mirror(t, "ann", "Ann");

    const saved = await t.withIdentity(who("ann")).action(api.workspaceModelKeys.manage.save, {
      apiKey: `  ${KEY}\n`,
    });
    const settings = await t.withIdentity(who("ann")).query(api.workspaceModelKeys.manage.settings, {});

    for (const result of [saved, settings]) expect(JSON.stringify(result)).not.toContain(KEY);
    expect(saved).toMatchObject({ last4: "0001", status: "valid", addedByName: "Ann" });
    expect(settings).toMatchObject({ role: "owner", key: { last4: "0001", addedByUserId: "ann" } });
    const [row] = await rows(t);
    expect(row!.keyCipher).not.toContain(KEY);
    expect(await openWorkspaceKey(acme, "openrouter", row!.keyCipher)).toBe(KEY);
    expect(await lines(t, acme)).toMatchObject([
      { actorUserId: "ann", actorName: "Ann", event: { kind: "company_key_saved", provider: "openrouter" } },
    ]);
  });

  test("a key the provider turns down is not saved, and a working key is kept", async () => {
    openRouterSays("valid");
    const t = convexTest(schema, modules);
    const acme = await workspace(t, "Acme", "ann");
    await seat(t, acme, "ann", "admin");
    const as = t.withIdentity(who("ann"));
    await as.action(api.workspaceModelKeys.manage.save, { apiKey: KEY });

    openRouterSays("invalid");
    await expect(as.action(api.workspaceModelKeys.manage.save, { apiKey: OTHER })).rejects.toThrow(/didn't accept/);
    expect(await rows(t)).toHaveLength(1);
    expect((await as.query(api.workspaceModelKeys.manage.settings, {}))).toMatchObject({
      key: { last4: "0001", status: "valid" },
    });
  });

  test("a plain member cannot add a key or read it", async () => {
    openRouterSays("valid");
    const t = convexTest(schema, modules);
    const acme = await workspace(t, "Acme", "ann");
    await seat(t, acme, "ann", "admin");
    await seat(t, acme, "mia", "member");
    await t.withIdentity(who("ann")).action(api.workspaceModelKeys.manage.save, { apiKey: KEY });

    await expect(
      t.withIdentity(who("mia")).action(api.workspaceModelKeys.manage.save, { apiKey: OTHER }),
    ).rejects.toThrow(/permission/i);
    const seen = await t.withIdentity(who("mia")).query(api.workspaceModelKeys.manage.settings, {});
    expect(seen).toMatchObject({ role: "member", key: { addedByUserId: "ann" } });
    expect(seen).not.toHaveProperty("key.last4");
    expect(JSON.stringify(seen)).not.toContain(KEY);
    expect(JSON.stringify(seen)).not.toContain("0001");

    const reply = await resolveWorkspaceModelKey(actionCtx(t), "mia");
    expect(reply).toMatchObject({ outcome: "use", route: { kind: "openrouter", source: "workspace" } });
    if (reply.outcome === "use") expect(reply.route.apiKey).toBe(KEY);
  });

  test("another company's member cannot see or use this key", async () => {
    openRouterSays("valid");
    const t = convexTest(schema, modules);
    const acme = await workspace(t, "Acme", "ann");
    const beta = await workspace(t, "Beta", "bob");
    await seat(t, acme, "ann", "admin");
    await seat(t, beta, "bob", "member");
    await t.withIdentity(who("ann")).action(api.workspaceModelKeys.manage.save, { apiKey: KEY });

    const seen = await t.withIdentity(who("bob")).query(api.workspaceModelKeys.manage.settings, {});
    expect(seen).toEqual({ role: "member", key: null });
    expect(await resolveWorkspaceModelKey(actionCtx(t), "bob")).toEqual({ outcome: "skip" });
    const [row] = await rows(t);
    expect(row!.workspaceId).toBe(acme);
    await expect(openWorkspaceKey(beta, "openrouter", row!.keyCipher)).rejects.toThrow();
  });

  test("a removed member cannot read the key, and the row stays", async () => {
    openRouterSays("valid");
    const t = convexTest(schema, modules);
    const acme = await workspace(t, "Acme", "ann");
    const rex = await seat(t, acme, "rex", "admin");
    await seat(t, acme, "ann", "owner");
    await mirror(t, "rex", "Rex");
    await t.withIdentity(who("rex")).action(api.workspaceModelKeys.manage.save, { apiKey: KEY });
    await t.run((ctx) => ctx.db.patch(rex, { status: "removed" }));

    await expect(t.withIdentity(who("rex")).query(api.workspaceModelKeys.manage.settings, {})).rejects.toThrow(
      /access/i,
    );
    expect(await resolveWorkspaceModelKey(actionCtx(t), "rex")).toEqual({ outcome: "skip" });
    const [row] = await rows(t);
    expect(row).toMatchObject({ addedByUserId: "rex", addedByName: "Rex" });
    expect(await lines(t, acme)).toHaveLength(1);
    const reply = await resolveWorkspaceModelKey(actionCtx(t), "ann");
    expect(reply).toMatchObject({ outcome: "use", route: { source: "workspace" } });
  });

  test("two admins saving at once leave one row that still opens", async () => {
    openRouterSays("valid");
    const t = convexTest(schema, modules);
    const acme = await workspace(t, "Acme", "ann");
    await seat(t, acme, "ada", "admin");
    await seat(t, acme, "bea", "admin");
    const save = (userId: string, apiKey: string) =>
      t.withIdentity(who(userId)).action(api.workspaceModelKeys.manage.save, { apiKey });

    const settled = await Promise.allSettled([save("ada", KEY), save("bea", OTHER)]);

    const stored = await rows(t);
    expect(stored).toHaveLength(1);
    expect(settled.some((result) => result.status === "fulfilled")).toBe(true);
    for (const result of settled) {
      if (result.status === "rejected") expect(String(result.reason)).toMatch(/changed/);
    }
    const plain = await openWorkspaceKey(acme, "openrouter", stored[0]!.keyCipher);
    expect([KEY, OTHER]).toContain(plain);
    expect(stored[0]!.last4).toBe(plain.slice(-4));
    expect(stored[0]!.keyCipher).not.toContain(KEY);
    expect(stored[0]!.keyCipher).not.toContain(OTHER);
  });
});

describe("a save stays with the workspace and row it started with", () => {
  test("a seat that moves during the check does not write the other workspace", async () => {
    openRouterSays("valid");
    const t = convexTest(schema, modules);
    const acme = await workspace(t, "Acme", "ann");
    const beta = await workspace(t, "Beta", "bob");
    const acmeSeat = await seat(t, acme, "ann", "admin");
    await seat(t, beta, "bob", "admin");
    await t.withIdentity(who("bob")).action(api.workspaceModelKeys.manage.save, { apiKey: OTHER });

    vi.stubGlobal("fetch", async () => {
      await t.run((ctx) => ctx.db.patch(acmeSeat, { status: "removed", updatedAt: 2 }));
      await t.run((ctx) =>
        ctx.db.insert("memberships", {
          workspaceId: beta,
          userId: "ann",
          email: "ann@acme.test",
          name: "ann",
          role: "admin",
          status: "active",
          createdAt: 2,
          updatedAt: 2,
        }),
      );
      return Response.json({ data: { label: "sk-or-...0001", is_management_key: false } });
    });

    await expect(
      t.withIdentity(who("ann")).action(api.workspaceModelKeys.manage.save, { apiKey: KEY }),
    ).rejects.toThrow(/permission/i);
    const stored = await rows(t);
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({ workspaceId: beta, last4: "0002" });
    expect(await openWorkspaceKey(beta, "openrouter", stored[0]!.keyCipher)).toBe(OTHER);
    expect(await lines(t, beta)).toMatchObject([
      { actorUserId: "bob", event: { kind: "company_key_saved", provider: "openrouter" } },
    ]);
    expect(await lines(t, acme)).toHaveLength(0);
  });

  test("a replacement still in flight does not put a removed key back", async () => {
    openRouterSays("valid");
    const t = convexTest(schema, modules);
    const acme = await workspace(t, "Acme", "ann");
    await seat(t, acme, "ann", "owner");
    await seat(t, acme, "bea", "admin");
    await t.withIdentity(who("ann")).action(api.workspaceModelKeys.manage.save, { apiKey: KEY });

    vi.stubGlobal("fetch", async () => {
      await t.withIdentity(who("ann")).mutation(api.workspaceModelKeys.manage.remove, {});
      return Response.json({ data: { label: "sk-or-...0002", is_management_key: false } });
    });

    await expect(
      t.withIdentity(who("bea")).action(api.workspaceModelKeys.manage.save, { apiKey: OTHER }),
    ).rejects.toThrow(/changed/);
    expect(await rows(t)).toHaveLength(0);
    expect(await lines(t, acme)).toMatchObject([
      { event: { kind: "company_key_saved", provider: "openrouter" } },
      { event: { kind: "company_key_removed", provider: "openrouter" } },
    ]);
  });

  test("a first save still in flight does not fill the gap a later remove left", async () => {
    const t = convexTest(schema, modules);
    const acme = await workspace(t, "Acme", "ann");
    await seat(t, acme, "ann", "owner");
    await seat(t, acme, "bea", "admin");

    vi.stubGlobal("fetch", async () => {
      vi.stubGlobal("fetch", async () =>
        Response.json({ data: { label: "sk-or-...0002", is_management_key: false } }),
      );
      await t.withIdentity(who("bea")).action(api.workspaceModelKeys.manage.save, { apiKey: OTHER });
      await t.withIdentity(who("bea")).mutation(api.workspaceModelKeys.manage.remove, {});
      return Response.json({ data: { label: "sk-or-...0001", is_management_key: false } });
    });

    await expect(
      t.withIdentity(who("ann")).action(api.workspaceModelKeys.manage.save, { apiKey: KEY }),
    ).rejects.toThrow(/changed/);
    expect(await rows(t)).toHaveLength(0);
    const generations = await t.run((ctx) => ctx.db.query("workspaceKeyRemovals").collect());
    expect(generations).toEqual([expect.objectContaining({ workspaceId: acme, generation: 1 })]);
    expect(await lines(t, acme)).toMatchObject([
      { actorUserId: "bea", event: { kind: "company_key_saved", provider: "openrouter" } },
      { actorUserId: "bea", event: { kind: "company_key_removed", provider: "openrouter" } },
    ]);
  });

  test("a fresh save after remove still stores a key", async () => {
    openRouterSays("valid");
    const t = convexTest(schema, modules);
    const acme = await workspace(t, "Acme", "ann");
    await seat(t, acme, "ann", "owner");
    const as = t.withIdentity(who("ann"));
    await as.action(api.workspaceModelKeys.manage.save, { apiKey: KEY });
    await as.mutation(api.workspaceModelKeys.manage.remove, {});

    const saved = await as.action(api.workspaceModelKeys.manage.save, { apiKey: OTHER });

    expect(saved).toMatchObject({ last4: "0002", status: "valid" });
    expect(JSON.stringify(saved)).not.toContain(OTHER);
    const [row] = await rows(t);
    expect(row).toMatchObject({ workspaceId: acme, last4: "0002", status: "valid" });
    expect(await openWorkspaceKey(acme, "openrouter", row!.keyCipher)).toBe(OTHER);
    expect(await lines(t, acme)).toMatchObject([
      { event: { kind: "company_key_saved", provider: "openrouter" } },
      { event: { kind: "company_key_removed", provider: "openrouter" } },
      { event: { kind: "company_key_saved", provider: "openrouter" } },
    ]);
  });

  test("an HTML 200 does not replace a working key", async () => {
    openRouterSays("valid");
    const t = convexTest(schema, modules);
    const acme = await workspace(t, "Acme", "ann");
    await seat(t, acme, "ann", "admin");
    const as = t.withIdentity(who("ann"));
    await as.action(api.workspaceModelKeys.manage.save, { apiKey: KEY });

    vi.stubGlobal(
      "fetch",
      async () => new Response("<html>Back soon</html>", { status: 200, headers: { "content-type": "text/html" } }),
    );
    await expect(as.action(api.workspaceModelKeys.manage.save, { apiKey: OTHER })).rejects.toThrow(/current one was kept/);
    const [row] = await rows(t);
    expect(row).toMatchObject({ last4: "0001", status: "valid" });
    expect(await openWorkspaceKey(acme, "openrouter", row!.keyCipher)).toBe(KEY);
    expect(await lines(t, acme)).toHaveLength(1);

    vi.stubGlobal("fetch", async () => Response.json({ status: "ok" }));
    await expect(as.action(api.workspaceModelKeys.manage.save, { apiKey: OTHER })).rejects.toThrow(/current one was kept/);
    expect(await openWorkspaceKey(acme, "openrouter", (await rows(t))[0]!.keyCipher)).toBe(KEY);
  });
});

describe("checking and removing a saved key", () => {
  test("an admin can check it again, and the key never comes back", async () => {
    openRouterSays("valid");
    const t = convexTest(schema, modules);
    const acme = await workspace(t, "Acme", "ann");
    await seat(t, acme, "ann", "admin");
    await seat(t, acme, "mia", "member");
    const as = t.withIdentity(who("ann"));
    await as.action(api.workspaceModelKeys.manage.save, { apiKey: KEY });

    const checked = await as.action(api.workspaceModelKeys.manage.recheck, {});
    expect(checked).toMatchObject({ last4: "0001", status: "valid" });
    expect(JSON.stringify(checked)).not.toContain(KEY);
    await expect(t.withIdentity(who("mia")).action(api.workspaceModelKeys.manage.recheck, {})).rejects.toThrow(
      /permission/i,
    );
  });

  test("an admin can remove it, and the change is recorded", async () => {
    openRouterSays("valid");
    const t = convexTest(schema, modules);
    const acme = await workspace(t, "Acme", "ann");
    await seat(t, acme, "ann", "owner");
    await seat(t, acme, "mia", "member");
    await mirror(t, "ann", "Ann");
    const as = t.withIdentity(who("ann"));
    await as.action(api.workspaceModelKeys.manage.save, { apiKey: KEY });

    await expect(t.withIdentity(who("mia")).mutation(api.workspaceModelKeys.manage.remove, {})).rejects.toThrow(
      /permission/i,
    );
    expect(await as.mutation(api.workspaceModelKeys.manage.remove, {})).toBeNull();
    expect(await as.query(api.workspaceModelKeys.manage.settings, {})).toMatchObject({ key: null });
    expect(await rows(t)).toHaveLength(0);
    expect(await lines(t, acme)).toMatchObject([
      { event: { kind: "company_key_saved", provider: "openrouter" } },
      { actorUserId: "ann", actorName: "Ann", event: { kind: "company_key_removed", provider: "openrouter" } },
    ]);
  });
});

describe("the switch, off unless it is exactly on", () => {
  test("nothing is shown and nothing is read", async () => {
    vi.stubEnv("FES_COMPANY_KEY", "");
    const t = convexTest(schema, modules);
    const acme = await workspace(t, "Acme", "ann");
    await seat(t, acme, "ann", "admin");
    await t.run((ctx) =>
      ctx.db.insert("workspaceModelKeys", {
        workspaceId: acme,
        provider: "openrouter",
        keyCipher: "not-a-cipher",
        last4: "9999",
        status: "valid",
        addedByUserId: "ann",
        addedAt: 1,
      }),
    );

    expect(await t.withIdentity(who("ann")).query(api.workspaceModelKeys.manage.settings, {})).toBeNull();
    await expect(
      t.withIdentity(who("ann")).action(api.workspaceModelKeys.manage.save, { apiKey: KEY }),
    ).rejects.toThrow(/turned off/);
    expect(await resolveWorkspaceModelKey(actionCtx(t), "ann")).toEqual({ outcome: "skip" });
    expect(await rows(t)).toHaveLength(1);
  });
});

describe("a key that fails does not become a skip", () => {
  test("a copied cipher tells the person instead of handing the key over", async () => {
    const t = convexTest(schema, modules);
    const acme = await workspace(t, "Acme", "ann");
    const beta = await workspace(t, "Beta", "bea");
    await seat(t, acme, "mia", "member");
    const cipher = await sealWorkspaceKey(beta, "openrouter", KEY);
    await t.run((ctx) =>
      ctx.db.insert("workspaceModelKeys", {
        workspaceId: acme,
        provider: "openrouter",
        keyCipher: cipher,
        last4: "0001",
        status: "valid",
        addedByUserId: "ann",
        addedAt: 1,
      }),
    );

    const decision = await resolveWorkspaceModelKey(actionCtx(t), "mia");
    expect(decision).toEqual({ outcome: "fail", problem: "unreadable" });
    expect(JSON.stringify(decision)).not.toContain(KEY);
  });

  test("a key the provider already turned down fails the reply", async () => {
    const asked = openRouterSays("valid");
    const t = convexTest(schema, modules);
    const acme = await workspace(t, "Acme", "ann");
    await seat(t, acme, "mia", "member");
    const cipher = await sealWorkspaceKey(acme, "openrouter", KEY);
    await t.run((ctx) =>
      ctx.db.insert("workspaceModelKeys", {
        workspaceId: acme,
        provider: "openrouter",
        keyCipher: cipher,
        last4: "0001",
        status: "invalid",
        verifiedAt: Date.now(),
        addedByUserId: "ann",
        addedAt: 1,
      }),
    );

    expect(await resolveWorkspaceModelKey(actionCtx(t), "mia")).toEqual({
      outcome: "fail",
      problem: "invalid",
    });
    expect(asked).not.toHaveBeenCalled();
  });
});

describe("the same check quota as a personal key", () => {
  test("twelve checks in a minute, shared with that person's own key", async () => {
    openRouterSays("valid");
    const t = convexTest(schema, modules);
    const acme = await workspace(t, "Acme", "ann");
    await seat(t, acme, "ann", "admin");
    const as = t.withIdentity(who("ann"));
    for (let i = 0; i < 12; i += 1) {
      await as.action(api.workspaceModelKeys.manage.save, { apiKey: KEY });
    }
    await expect(as.action(api.workspaceModelKeys.manage.save, { apiKey: KEY })).rejects.toThrow(
      /Too many key checks/,
    );
    await expect(
      as.action(api.modelKeys.manage.save, { provider: "openrouter", apiKey: OTHER }),
    ).rejects.toThrow(/Too many key checks/);
  });
});
