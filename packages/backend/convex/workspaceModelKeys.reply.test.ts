/// <reference types="vite/client" />
import { APICallError } from "ai";
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import type { ActionCtx } from "./_generated/server";
import { encryptSecret } from "./inference/crypto";
import schema from "./schema";
import { resolveReplyKey, sharedReplyBalance, workspaceKeyRefused } from "./workspaceModelKeys/reply";
import { sealWorkspaceKey } from "./workspaceModelKeys/vault";

const modules = import.meta.glob("./**/*.ts");
type T = ReturnType<typeof convexTest>;

const OWN = "sk-or-" + "v1-person-0001";
const COMPANY = "sk-or-" + "v1-company-0002";
const DEPLOYMENT = "sk-or-" + "v1-shared-0003";
const ISSUER = "https://test.fes.ai";

function randomKeyB64(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...bytes));
}

function actionCtx(t: T): ActionCtx {
  return { runQuery: t.query, runMutation: t.mutation, runAction: t.action } as unknown as ActionCtx;
}

async function workspace(t: T) {
  return t.run((ctx) =>
    ctx.db.insert("workspaces", { name: "Acme", ownerUserId: "ann", createdAt: 1, kind: "company" }),
  );
}

async function seat(t: T, workspaceId: Id<"workspaces">) {
  await t.run((ctx) =>
    ctx.db.insert("memberships", {
      workspaceId,
      userId: "ann",
      email: "ann@acme.test",
      name: "Ann",
      role: "member",
      status: "active",
      createdAt: 1,
      updatedAt: 1,
    }),
  );
}

async function ownKey(t: T, status: "valid" | "invalid") {
  const keyCipher = await encryptSecret(OWN, "modelKeys");
  await t.run((ctx) =>
    ctx.db.insert("userModelKeys", {
      userId: "ann",
      provider: "openrouter",
      keyCipher,
      last4: "0001",
      status,
      verifiedAt: Date.now(),
      createdAt: 1,
    }),
  );
}

async function companyKey(t: T, workspaceId: Id<"workspaces">, status: "valid" | "invalid", plain = COMPANY) {
  const keyCipher = await sealWorkspaceKey(workspaceId, "openrouter", plain);
  await t.run((ctx) =>
    ctx.db.insert("workspaceModelKeys", {
      workspaceId,
      provider: "openrouter",
      keyCipher,
      last4: plain.slice(-4),
      status,
      verifiedAt: Date.now(),
      addedByUserId: "bea",
      addedAt: 1,
    }),
  );
}

const refused = new APICallError({
  message: "No.",
  url: "https://openrouter.ai/api/v1/chat/completions",
  requestBodyValues: {},
  statusCode: 401,
  responseBody: "unauthorized",
});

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

describe("which key a reply uses", () => {
  test("a person's own key wins, and a broken company cipher is not opened", async () => {
    const t = convexTest(schema, modules);
    const acme = await workspace(t);
    await seat(t, acme);
    await ownKey(t, "valid");
    await companyKey(t, acme, "valid", "not-a-real-cipher");

    const picked = await resolveReplyKey(actionCtx(t), "ann");

    expect(picked).toEqual({ outcome: "use", route: { kind: "openrouter", apiKey: OWN, source: "user" } });
  });

  test("a failed own key uses the deployment key, not the company key", async () => {
    vi.stubEnv("OPENROUTER_API_KEY", DEPLOYMENT);
    const t = convexTest(schema, modules);
    const acme = await workspace(t);
    await seat(t, acme);
    await ownKey(t, "invalid");
    await companyKey(t, acme, "valid");

    const picked = await resolveReplyKey(actionCtx(t), "ann");

    expect(picked).toEqual({
      outcome: "use",
      route: { kind: "openrouter", apiKey: DEPLOYMENT, source: "deployment" },
    });
  });

  test("a failed own key with no deployment key stops on that key", async () => {
    const t = convexTest(schema, modules);
    const acme = await workspace(t);
    await seat(t, acme);
    await ownKey(t, "invalid");
    await companyKey(t, acme, "valid");

    const picked = await resolveReplyKey(actionCtx(t), "ann");

    expect(picked).toEqual({ outcome: "stop", content: "__MODEL_KEY__:key_invalid" });
  });

  test("with no own key, the company key is used and credits are not", async () => {
    vi.stubEnv("OPENROUTER_API_KEY", DEPLOYMENT);
    const t = convexTest(schema, modules);
    const acme = await workspace(t);
    await seat(t, acme);
    await companyKey(t, acme, "valid");

    const picked = await resolveReplyKey(actionCtx(t), "ann");

    expect(picked).toEqual({
      outcome: "use",
      route: { kind: "openrouter", apiKey: COMPANY, source: "workspace" },
    });
  });

  test("a company key that already failed does not fall through to credits", async () => {
    vi.stubEnv("OPENROUTER_API_KEY", DEPLOYMENT);
    const t = convexTest(schema, modules);
    const acme = await workspace(t);
    await seat(t, acme);
    await companyKey(t, acme, "invalid");

    const picked = await resolveReplyKey(actionCtx(t), "ann");

    expect(picked).toEqual({
      outcome: "stop",
      content: "The workspace key was turned down. Ask an admin to update it in Settings.",
    });
  });

  test("with the switch off, a reply uses credits and does not read the cipher", async () => {
    vi.stubEnv("FES_COMPANY_KEY", "");
    vi.stubEnv("OPENROUTER_API_KEY", DEPLOYMENT);
    const t = convexTest(schema, modules);
    const acme = await workspace(t);
    await seat(t, acme);
    await companyKey(t, acme, "valid", "not-a-real-cipher");

    const picked = await resolveReplyKey(actionCtx(t), "ann");

    expect(picked).toEqual({
      outcome: "use",
      route: { kind: "openrouter", apiKey: DEPLOYMENT, source: "deployment" },
    });
  });
});

describe("a company key is not the shared balance", () => {
  test("it skips the hold, and a deployment key does not", () => {
    expect(sharedReplyBalance({ kind: "openrouter", apiKey: COMPANY, source: "workspace" })).toBe(false);
    expect(sharedReplyBalance({ kind: "openrouter", apiKey: OWN, source: "user" })).toBe(false);
    expect(sharedReplyBalance({ kind: "openrouter", apiKey: DEPLOYMENT, source: "deployment" })).toBe(true);
    expect(sharedReplyBalance({ kind: "plan", provider: "claude" })).toBe(false);
  });
});

describe("a company key refused partway", () => {
  test("marks the company row and leaves the member's key alone", async () => {
    vi.stubGlobal("fetch", async () => new Response("unauthorized", { status: 401 }));
    const t = convexTest(schema, modules);
    const acme = await workspace(t);
    await seat(t, acme);
    await ownKey(t, "valid");
    await companyKey(t, acme, "valid");

    const said = await workspaceKeyRefused(actionCtx(t), { error: refused, userId: "ann", apiKey: COMPANY });

    expect(said).toMatch(/turned down/);
    const [company, personal] = await t.run(async (ctx) => [
      (await ctx.db.query("workspaceModelKeys").collect())[0],
      (await ctx.db.query("userModelKeys").collect())[0],
    ]);
    expect(company).toMatchObject({ status: "invalid" });
    expect(personal).toMatchObject({ status: "valid", userId: "ann" });
  });

  test("a key that still checks out is not marked, and another failure is left alone", async () => {
    vi.stubGlobal("fetch", async () => Response.json({ data: { label: "sk-or-...0002" } }));
    const t = convexTest(schema, modules);
    const acme = await workspace(t);
    await seat(t, acme);
    await companyKey(t, acme, "valid");
    const ctx = actionCtx(t);

    expect(await workspaceKeyRefused(ctx, { error: refused, userId: "ann", apiKey: COMPANY })).toBeNull();
    expect(await workspaceKeyRefused(ctx, { error: new Error("overloaded"), userId: "ann", apiKey: COMPANY })).toBeNull();
    expect((await t.run((ctx) => ctx.db.query("workspaceModelKeys").collect()))[0]).toMatchObject({ status: "valid" });
  });
});

describe("the settings query still hides the key", () => {
  test("a member does not receive it from the reply path's table", async () => {
    const t = convexTest(schema, modules);
    const acme = await workspace(t);
    await seat(t, acme);
    await companyKey(t, acme, "valid");
    const as = t.withIdentity({ subject: "ann", issuer: ISSUER, tokenIdentifier: `${ISSUER}|ann` });

    const settings = await as.query(api.workspaceModelKeys.manage.settings, {});

    expect(JSON.stringify(settings)).not.toContain(COMPANY);
    expect(settings).toMatchObject({ role: "member", key: { addedByUserId: "bea" } });
  });
});
