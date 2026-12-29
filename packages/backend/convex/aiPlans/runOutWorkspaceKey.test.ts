/// <reference types="vite/client" />
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";

import { addBillingSeat, autumnFixture, seedBillingWorkspace } from "../../tests/fixtures/autumn";
import { api } from "../_generated/api";
import { as } from "../modelKeys/ownKeys.fixtures";
import { sealWorkspaceKey } from "../workspaceModelKeys/vault";
import {
  ANN, ANSWERS, ask, choose, connect, replies, said, settle, setup, SHARED_KEY, startProviders, stubRunOutEnv, type T,
} from "./runOut.fixtures";

/* A workspace's own key beside a reply that moves: a move never spends it, and
   a reply running on it never moves. */

const WORKSPACE_KEY = "sk-or-" + "test-company";

beforeAll(async () => {
  const modules = import.meta.glob("/convex/**/*.ts");
  const entries = ["/convex/messages.ts", "/convex/inference.ts", "/convex/membership/turnAccess.ts"];
  await Promise.all(entries.map((path) => modules[path]!()));
}, 120_000);

beforeEach(() => {
  vi.useFakeTimers();
  stubRunOutEnv();
  vi.stubEnv("FES_COMPANY_KEY", "on");
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

/** Ann has a seat in a workspace that saved a key, and no OpenRouter key of her own. */
async function seatedWithWorkspaceKey(t: T) {
  return await t.run(async (ctx) => {
    const workspaceId = await seedBillingWorkspace(ctx, "olive");
    await addBillingSeat(ctx, ANN, workspaceId);
    const keyId = await ctx.db.insert("workspaceModelKeys", {
      workspaceId,
      provider: "openrouter",
      keyCipher: await sealWorkspaceKey(workspaceId, "openrouter", WORKSPACE_KEY),
      last4: WORKSPACE_KEY.slice(-4),
      status: "valid",
      verifiedAt: Date.now(),
      addedByUserId: "olive",
      addedAt: 1,
    });
    return { workspaceId, keyId };
  });
}

test("a reply that moves drops the workspace key it was sent with, and Try again brings it back", async () => {
  const t = await setup();
  const { answers, asked } = startProviders();
  answers.chatgpt = ANSWERS.limit;
  const binding = await seatedWithWorkspaceKey(t);
  await connect(t, "chatgpt");
  await connect(t, "grok");
  await choose(t, "next");
  const reply = await ask(t);

  expect(reply).toMatchObject({ content: said("grok"), companyKey: null, switched: { sent: { companyKey: binding } } });

  delete answers.chatgpt;
  await as(t, ANN).mutation(api.messages.resetAssistantMessage, { threadId: reply.threadId, messageId: reply._id });
  await settle(t);
  expect((await replies(t))[0]).toMatchObject({ content: said("chatgpt"), companyKey: binding });
  expect(asked.map(({ key }) => key)).not.toContain(WORKSPACE_KEY);
});

test("Use my credits runs on FES AI's key, never the workspace's", async () => {
  const t = await setup();
  vi.stubEnv("AUTUMN_SECRET_KEY", "fixture-only");
  vi.stubEnv("FES_WORKSPACE_BILLING", "on");
  const customer = { features: { usage: { balance: 100 }, extra_usage: { balance: 0 }, messages: { balance: 20 } } };
  const { answers, asked } = startProviders(async (request) => {
    if (new URL(request.url).pathname.startsWith("/v1/customers")) {
      return Response.json({ id: "company", products: [{ id: "turbo", status: "active" }], ...customer });
    }
    return (await autumnFixture(request, customer)) ?? Response.json({ allowed: true, success: true, id: "event" });
  });
  answers.chatgpt = ANSWERS.limit;
  await seatedWithWorkspaceKey(t);
  await connect(t, "chatgpt");
  await choose(t, "credits");
  const reply = await ask(t);

  expect(reply).toMatchObject({ content: said("openrouter"), companyKey: null, switched: { to: { kind: "credits" } } });
  expect(asked.map(({ key }) => key).slice(1)).toEqual([SHARED_KEY]);
});

describe("a reply on the workspace's key", () => {
  test.each<[string, () => Response]>([
    ["out of credit", ANSWERS.refused(402, "insufficient_quota")],
    ["turned down", ANSWERS.refused(401, "invalid_api_key")],
  ])("never moves when the key is %s", async (_, answer) => {
    const t = await setup();
    const { answers, asked } = startProviders();
    answers.openrouter = answer;
    await seatedWithWorkspaceKey(t);
    await connect(t, "chatgpt");
    await connect(t, "grok");
    await choose(t, "next");
    const reply = await ask(t, "Auto");

    expect(reply.status).toBe("error");
    expect(reply).not.toHaveProperty("switched");
    expect(new Set(asked.map(({ who, key }) => `${who} ${key}`))).toEqual(new Set([`openrouter ${WORKSPACE_KEY}`]));
  });
});
