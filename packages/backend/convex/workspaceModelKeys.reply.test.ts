/// <reference types="vite/client" />
import streaming from "@convex-dev/persistent-text-streaming/test";
import { APICallError } from "ai";
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import type { ActionCtx } from "./_generated/server";
import { encryptSecret } from "./inference/crypto";
import schema from "./schema";
import { drainQueuedMessages } from "./messageQueue";
import { companyKeyChoiceForSend } from "./workspaceModelKeys/funding";
import { authorizeBoundSpend, resolveReplyKey, sharedReplyBalance, workspaceKeyRefused } from "./workspaceModelKeys/reply";
import { sealWorkspaceKey } from "./workspaceModelKeys/vault";

const modules = import.meta.glob("./**/*.ts");
type T = ReturnType<typeof convexTest>;

const OWN = "sk-or-" + "v1-person-0001";
const COMPANY = "sk-or-" + "v1-company-0002";
const OTHER = "sk-or-" + "v1-other-0009";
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
  return t.run((ctx) =>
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

async function bindingOf(t: T, workspaceId: Id<"workspaces">, apiKey = COMPANY) {
  const row = (await t.run((ctx) => ctx.db.query("workspaceModelKeys").collect())).find(
    (item) => item.workspaceId === workspaceId,
  );
  if (!row) throw new Error("missing company key");
  return { workspaceId: row.workspaceId, keyId: row._id, keyCipher: row.keyCipher, apiKey };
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
    const keyId = await companyKey(t, acme, "valid");

    const picked = await resolveReplyKey(actionCtx(t), "ann", { workspaceId: acme, keyId });
    const absent = await resolveReplyKey(actionCtx(t), "ann");

    expect(picked).toMatchObject({
      outcome: "use",
      route: { kind: "openrouter", apiKey: COMPANY, source: "workspace", workspaceId: acme },
    });
    expect(absent).toMatchObject({ outcome: "use", route: { source: "deployment" } });
    if (picked.outcome === "use" && picked.route.source === "workspace") {
      expect(picked.route.keyId).toBeTruthy();
      expect(picked.route.keyCipher.length).toBeGreaterThan(0);
    }
  });

  test("a company key that already failed does not fall through to credits", async () => {
    vi.stubEnv("OPENROUTER_API_KEY", DEPLOYMENT);
    const t = convexTest(schema, modules);
    const acme = await workspace(t);
    await seat(t, acme);
    const keyId = await companyKey(t, acme, "invalid");

    const picked = await resolveReplyKey(actionCtx(t), "ann", { workspaceId: acme, keyId });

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
    expect(
      sharedReplyBalance({
        kind: "openrouter",
        apiKey: COMPANY,
        source: "workspace",
        workspaceId: "workspaces" as Id<"workspaces">,
        keyId: "workspaceModelKeys" as Id<"workspaceModelKeys">,
        keyCipher: "cipher",
      }),
    ).toBe(false);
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

    const said = await workspaceKeyRefused(actionCtx(t), { error: refused, binding: await bindingOf(t, acme) });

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

    const binding = await bindingOf(t, acme);
    expect(await workspaceKeyRefused(ctx, { error: refused, binding })).toBeNull();
    expect(await workspaceKeyRefused(ctx, { error: new Error("overloaded"), binding })).toBeNull();
    expect((await t.run((ctx) => ctx.db.query("workspaceModelKeys").collect()))[0]).toMatchObject({ status: "valid" });
  });
});

describe("a late refusal stays on the row the reply started with", () => {
  test("a seat move onto a reused secret does not mark the new workspace", async () => {
    vi.stubGlobal("fetch", async () => new Response("unauthorized", { status: 401 }));
    const t = convexTest(schema, modules);
    const acme = await workspace(t);
    const beta = await t.run((ctx) =>
      ctx.db.insert("workspaces", { name: "Beta", ownerUserId: "bea", createdAt: 1, kind: "company" }),
    );
    await seat(t, acme);
    await companyKey(t, acme, "valid");
    const started = await bindingOf(t, acme);
    await t.run(async (ctx) => {
      const seats = await ctx.db.query("memberships").collect();
      for (const row of seats) {
        if (row.workspaceId === acme) await ctx.db.patch(row._id, { status: "removed", updatedAt: 2 });
      }
    });
    await seat(t, beta);
    await companyKey(t, beta, "valid");

    const current = await t.query(internal.workspaceModelKeys.manage.keyForReply, { userId: "ann" });
    const said = await workspaceKeyRefused(actionCtx(t), { error: refused, binding: started });

    expect(current?.workspaceId).toBe(beta);
    expect(said).toMatch(/turned down/);
    const rows = await t.run((ctx) => ctx.db.query("workspaceModelKeys").collect());
    expect(rows.find((row) => row.workspaceId === acme)).toMatchObject({ status: "invalid" });
    expect(rows.find((row) => row.workspaceId === beta)).toMatchObject({ status: "valid" });
  });

  test("the same secret in another workspace is not the row that was sent", async () => {
    vi.stubGlobal("fetch", async () => new Response("unauthorized", { status: 401 }));
    const t = convexTest(schema, modules);
    const acme = await workspace(t);
    const beta = await t.run((ctx) =>
      ctx.db.insert("workspaces", { name: "Beta", ownerUserId: "bea", createdAt: 1, kind: "company" }),
    );
    await companyKey(t, acme, "valid");
    await companyKey(t, beta, "valid");

    await workspaceKeyRefused(actionCtx(t), { error: refused, binding: await bindingOf(t, acme) });

    const rows = await t.run((ctx) => ctx.db.query("workspaceModelKeys").collect());
    expect(rows.find((row) => row.workspaceId === acme)).toMatchObject({ status: "invalid" });
    expect(rows.find((row) => row.workspaceId === beta)).toMatchObject({ status: "valid" });
  });
});

describe("a reply keeps the company key it was sent on", () => {
  const left = "You are no longer in the workspace this reply was sent from, so it was not sent.";

  test("a member who is still seated uses the row the reply was sent on", async () => {
    vi.stubEnv("OPENROUTER_API_KEY", DEPLOYMENT);
    const t = convexTest(schema, modules);
    const acme = await workspace(t);
    await seat(t, acme);
    const keyId = await companyKey(t, acme, "valid");

    const picked = await resolveReplyKey(actionCtx(t), "ann", { workspaceId: acme, keyId });

    expect(picked).toMatchObject({
      outcome: "use",
      route: { apiKey: COMPANY, source: "workspace", workspaceId: acme, keyId },
    });
  });

  test("a seat that ended stops the reply, and does not fall through to credits", async () => {
    vi.stubEnv("OPENROUTER_API_KEY", DEPLOYMENT);
    const t = convexTest(schema, modules);
    const acme = await workspace(t);
    await seat(t, acme);
    const keyId = await companyKey(t, acme, "valid");
    await t.run(async (ctx) => {
      await ctx.db.patch(keyId, { keyCipher: "not-a-real-cipher" });
      const seats = await ctx.db.query("memberships").collect();
      for (const row of seats) await ctx.db.patch(row._id, { status: "removed", updatedAt: 2 });
    });

    const picked = await resolveReplyKey(actionCtx(t), "ann", { workspaceId: acme, keyId });

    expect(picked).toEqual({ outcome: "stop", content: left });
  });

  test("a seat move does not spend from the company they left, or the one they joined", async () => {
    vi.stubEnv("OPENROUTER_API_KEY", DEPLOYMENT);
    const t = convexTest(schema, modules);
    const acme = await workspace(t);
    const beta = await t.run((ctx) =>
      ctx.db.insert("workspaces", { name: "Beta", ownerUserId: "bea", createdAt: 1, kind: "company" }),
    );
    await seat(t, acme);
    const keyId = await companyKey(t, acme, "valid");
    await t.run(async (ctx) => {
      await ctx.db.patch(keyId, { keyCipher: "not-a-real-cipher" });
      const seats = await ctx.db.query("memberships").collect();
      for (const row of seats) {
        if (row.workspaceId === acme) await ctx.db.patch(row._id, { status: "removed", updatedAt: 2 });
      }
    });
    await seat(t, beta);
    await companyKey(t, beta, "valid", OTHER);

    const picked = await resolveReplyKey(actionCtx(t), "ann", { workspaceId: acme, keyId });

    expect(picked).toEqual({ outcome: "stop", content: left });
  });

  test("a removed company key stops, and does not fall through to credits", async () => {
    vi.stubEnv("OPENROUTER_API_KEY", DEPLOYMENT);
    const t = convexTest(schema, modules);
    const acme = await workspace(t);
    await seat(t, acme);
    const keyId = await companyKey(t, acme, "valid");
    await t.run(async (ctx) => {
      const rows = await ctx.db.query("workspaceModelKeys").collect();
      for (const row of rows) await ctx.db.delete(row._id);
    });

    const picked = await resolveReplyKey(actionCtx(t), "ann", { workspaceId: acme, keyId });

    expect(picked).toEqual({
      outcome: "stop",
      content: "The workspace key was removed, so this reply was not sent.",
    });
  });

  test("a reply sent without a company key does not pick one up later", async () => {
    vi.stubEnv("OPENROUTER_API_KEY", DEPLOYMENT);
    const t = convexTest(schema, modules);
    const acme = await workspace(t);
    await seat(t, acme);
    await companyKey(t, acme, "valid");

    const picked = await resolveReplyKey(actionCtx(t), "ann", null);

    expect(picked).toEqual({
      outcome: "use",
      route: { kind: "openrouter", apiKey: DEPLOYMENT, source: "deployment" },
    });
  });

  test("the send chooses the company row only when there is no own key", async () => {
    const t = convexTest(schema, modules);
    const acme = await workspace(t);
    await seat(t, acme);
    const keyId = await companyKey(t, acme, "valid");

    expect(await t.run((ctx) => companyKeyChoiceForSend(ctx, "ann"))).toEqual({
      workspaceId: acme,
      keyId,
    });

    await ownKey(t, "invalid");
    expect(await t.run((ctx) => companyKeyChoiceForSend(ctx, "ann"))).toBeNull();
  });

  test("moving a failed reply to FES AI drops the company key it was sent on", async () => {
    const t = convexTest(schema, modules);
    streaming.register(t);
    const acme = await workspace(t);
    await seat(t, acme);
    const keyId = await companyKey(t, acme, "valid");
    const funding = { workspaceId: acme, keyId };
    const threadId = await t.run((ctx) =>
      ctx.db.insert("threads", {
        userId: "ann",
        title: "Cooler",
        titleStatus: "ready",
        createdAt: 1,
        updatedAt: 1,
      }),
    );
    const insertFailed = (createdAt: number) =>
      t.run((ctx) =>
        ctx.db.insert("messages", {
          threadId,
          userId: "ann",
          role: "assistant",
          content: "The workspace key was removed, so this reply was not sent.",
          status: "error",
          companyKey: funding,
          createdAt,
          updatedAt: createdAt,
        }),
      );
    const failed = await insertFailed(2);
    const again = await insertFailed(3);
    const as = t.withIdentity({ subject: "ann", issuer: ISSUER, tokenIdentifier: `${ISSUER}|ann` });

    await as.mutation(api.messages.resetAssistantMessage, { threadId, messageId: again });
    expect((await t.run((ctx) => ctx.db.get(again)))?.companyKey).toEqual(funding);

    await as.mutation(api.messages.resetAssistantMessage, { threadId, messageId: failed, onDefaultModel: "Auto" });

    const moved = await t.run((ctx) => ctx.db.get(failed));
    expect(moved?.companyKey).toBeNull();
    expect(moved?.model).toBe("Auto");
    vi.stubEnv("OPENROUTER_API_KEY", DEPLOYMENT);
    const picked = await resolveReplyKey(actionCtx(t), "ann", moved?.companyKey);
    expect(picked).toMatchObject({ outcome: "use", route: { source: "deployment" } });
    expect(await t.run((ctx) => ctx.db.get(keyId))).not.toBeNull();
  });

  test("with the switch off, a send, a waiting message and Use FES AI store no companyKey field", async () => {
    vi.stubEnv("FES_COMPANY_KEY", "");
    vi.stubEnv("OPENROUTER_API_KEY", DEPLOYMENT);
    const t = convexTest(schema, modules);
    streaming.register(t);
    const acme = await workspace(t);
    await seat(t, acme);
    await companyKey(t, acme, "valid");
    const as = t.withIdentity({ subject: "ann", issuer: ISSUER, tokenIdentifier: `${ISSUER}|ann` });

    const sent = await as.mutation(api.messages.sendUserMessage, { content: "the condenser is loud" });
    const queued = await as.mutation(api.messageQueue.enqueue, {
      threadId: sent.threadId,
      content: "and the fan too",
    });
    expect(queued.sentNow).toBe(false);

    const rows = await t.run(async (ctx) => ({
      messages: await ctx.db.query("messages").collect(),
      waiting: await ctx.db.query("queuedMessages").collect(),
    }));
    expect(rows.messages.length).toBeGreaterThan(0);
    expect(rows.waiting).toHaveLength(1);
    for (const row of [...rows.messages, ...rows.waiting]) {
      expect(row).not.toHaveProperty("companyKey");
    }

    const user = rows.messages.find((row) => row.role === "user");
    const whileOff = await resolveReplyKey(actionCtx(t), "ann", user?.companyKey);
    expect(whileOff).toMatchObject({ outcome: "use", route: { source: "deployment" } });
    vi.stubEnv("FES_COMPANY_KEY", "on");
    const onceOn = await resolveReplyKey(actionCtx(t), "ann", user?.companyKey);
    expect(onceOn).toMatchObject({ outcome: "use", route: { source: "deployment" } });

    vi.stubEnv("FES_COMPANY_KEY", "");
    const failed = await t.run((ctx) =>
      ctx.db.insert("messages", {
        threadId: sent.threadId,
        userId: "ann",
        role: "assistant",
        content: "stopped",
        status: "error",
        createdAt: 4,
        updatedAt: 4,
      }),
    );
    await as.mutation(api.messages.resetAssistantMessage, {
      threadId: sent.threadId,
      messageId: failed,
      onDefaultModel: "Auto",
    });
    const moved = await t.run((ctx) => ctx.db.get(failed));
    expect(moved).not.toHaveProperty("companyKey");
    expect(moved?.model).toBe("Auto");
  });

  test("a reply sent with the switch off stays off the company key after it is switched on", async () => {
    vi.stubEnv("FES_COMPANY_KEY", "");
    vi.stubEnv("OPENROUTER_API_KEY", DEPLOYMENT);
    const t = convexTest(schema, modules);
    streaming.register(t);
    const acme = await workspace(t);
    await seat(t, acme);
    await companyKey(t, acme, "valid");
    const as = t.withIdentity({ subject: "ann", issuer: ISSUER, tokenIdentifier: `${ISSUER}|ann` });

    const sent = await as.mutation(api.messages.sendUserMessage, { content: "the condenser is loud" });
    const queued = await as.mutation(api.messageQueue.enqueue, {
      threadId: sent.threadId,
      content: "and the fan too",
    });
    expect(queued.sentNow).toBe(false);

    vi.stubEnv("FES_COMPANY_KEY", "on");
    await t.run((ctx) => ctx.db.patch(sent.assistantId, { status: "error" }));
    const retry = await as.mutation(api.messages.prepareAssistantRetryFromUser, {
      threadId: sent.threadId,
      userMessageId: sent.userMessageId,
    });
    if (!retry) throw new Error("retry did not start");
    await t.run(async (ctx) => {
      await ctx.db.patch(retry.assistantId, { status: "complete" });
      await drainQueuedMessages(ctx, sent.threadId);
    });

    const rows = await t.run((ctx) => ctx.db.query("messages").collect());
    const drained = rows.find((row) => row.role === "user" && row.content === "and the fan too");
    const retried = rows.find((row) => row._id === retry.assistantId);
    expect(drained).toBeTruthy();
    expect(retried).toBeTruthy();
    expect(rows.length).toBeGreaterThanOrEqual(4);
    for (const row of rows) {
      expect(row).not.toHaveProperty("companyKey");
    }
    for (const funding of [retried?.companyKey, drained?.companyKey]) {
      expect(await resolveReplyKey(actionCtx(t), "ann", funding)).toMatchObject({
        outcome: "use",
        route: { source: "deployment" },
      });
    }
  });

  test("Use FES AI still clears a company key the reply already carries when the switch is off", async () => {
    vi.stubEnv("FES_COMPANY_KEY", "");
    const t = convexTest(schema, modules);
    streaming.register(t);
    const acme = await workspace(t);
    await seat(t, acme);
    const keyId = await companyKey(t, acme, "valid");
    const threadId = await t.run((ctx) =>
      ctx.db.insert("threads", {
        userId: "ann",
        title: "Cooler",
        titleStatus: "ready",
        createdAt: 1,
        updatedAt: 1,
      }),
    );
    const failed = await t.run((ctx) =>
      ctx.db.insert("messages", {
        threadId,
        userId: "ann",
        role: "assistant",
        content: "The workspace key was removed, so this reply was not sent.",
        status: "error",
        companyKey: { workspaceId: acme, keyId },
        createdAt: 2,
        updatedAt: 2,
      }),
    );
    const as = t.withIdentity({ subject: "ann", issuer: ISSUER, tokenIdentifier: `${ISSUER}|ann` });

    await as.mutation(api.messages.resetAssistantMessage, {
      threadId,
      messageId: failed,
      onDefaultModel: "Auto",
    });

    expect((await t.run((ctx) => ctx.db.get(failed)))?.companyKey).toBeNull();
  });

  test("a seat that ends after the route was chosen cannot spend that key", async () => {
    vi.stubEnv("OPENROUTER_API_KEY", DEPLOYMENT);
    const t = convexTest(schema, modules);
    const acme = await workspace(t);
    await seat(t, acme);
    const keyId = await companyKey(t, acme, "valid");
    const picked = await resolveReplyKey(actionCtx(t), "ann", { workspaceId: acme, keyId });
    if (picked.outcome !== "use" || picked.route.source !== "workspace") {
      throw new Error("expected the company route");
    }
    const funding = { userId: "ann", workspaceId: acme, keyId, keyCipher: picked.route.keyCipher };

    expect(picked.route).toMatchObject({ source: "workspace", keyId });
    await t.run(async (ctx) => {
      const seats = await ctx.db.query("memberships").collect();
      for (const row of seats) await ctx.db.patch(row._id, { status: "removed", updatedAt: 2 });
    });

    expect(await authorizeBoundSpend(actionCtx(t), funding)).toEqual({ ok: false, content: left });
  });

  test("a replace stops a request that still holds the old credential", async () => {
    vi.stubEnv("OPENROUTER_API_KEY", DEPLOYMENT);
    const t = convexTest(schema, modules);
    const acme = await workspace(t);
    await seat(t, acme);
    const keyId = await companyKey(t, acme, "valid");
    const picked = await resolveReplyKey(actionCtx(t), "ann", { workspaceId: acme, keyId });
    if (picked.outcome !== "use" || picked.route.source !== "workspace") {
      throw new Error("expected the company route");
    }
    const opened = picked.route.keyCipher;
    const funding = { userId: "ann", workspaceId: acme, keyId, keyCipher: opened };

    expect(await authorizeBoundSpend(actionCtx(t), funding)).toEqual({ ok: true });
    await t.run(async (ctx) => {
      await ctx.db.patch(keyId, { keyCipher: `${opened}-replaced` });
    });

    expect(await authorizeBoundSpend(actionCtx(t), funding)).toEqual({
      ok: false,
      content: "The workspace key was replaced, so this reply was not sent.",
    });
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
