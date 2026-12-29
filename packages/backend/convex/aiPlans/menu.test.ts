/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { api } from "../_generated/api";
import schema from "../schema";
import { stubPlanEnv } from "./standIn.fixtures";
import type { AiPlanProvider } from "./tables";

/* What the model menu learns about the caller's plans. */

const modules = import.meta.glob("/convex/**/*.ts");
const MODELS = [{ id: "gpt-5.5", name: "GPT-5.5", vision: true, reasoning: true }];

const setup = () => convexTest(schema, modules);
type T = ReturnType<typeof setup>;

const as = (t: T, subject: string) =>
  t.withIdentity({ subject, issuer: "https://test.fes.ai", tokenIdentifier: `https://test.fes.ai|${subject}` });

async function connect(t: T, userId: string, provider: AiPlanProvider = "chatgpt", over = {}) {
  await t.run((ctx) =>
    ctx.db.insert("aiPlanConnections", {
      userId,
      provider,
      state: { kind: "connected", accessTokenCipher: "secret-access", expiresAt: 0 },
      createdAt: 0,
      models: { list: MODELS, checkedAt: 0 },
      ...over,
    }),
  );
}

const menu = (t: T, userId: string) => as(t, userId).query(api.aiPlans.menu.list);

beforeEach(() => stubPlanEnv("chatgpt,grok,claude"));
afterEach(() => vi.unstubAllEnvs());

describe("the caller's plans in the model menu", () => {
  test("their models and nothing else about the connection", async () => {
    const t = setup();
    await connect(t, "ann");
    expect(await menu(t, "ann")).toEqual([{ provider: "chatgpt", models: MODELS }]);
  });

  test("nobody sees another person's", async () => {
    const t = setup();
    await connect(t, "ann");
    expect(await menu(t, "bob")).toEqual([]);
    expect(await t.query(api.aiPlans.menu.list)).toEqual([]);
  });

  test("gone once it needs signing in again, is switched off or is disconnected", async () => {
    const t = setup();
    await connect(t, "ann", "chatgpt", { state: { kind: "needs_reconnect" } });
    expect(await menu(t, "ann")).toEqual([]);

    await connect(t, "cam");
    vi.stubEnv("FES_AI_PLANS", "grok");
    expect(await menu(t, "cam")).toEqual([]);
    vi.stubEnv("FES_AI_PLANS", "chatgpt");
    await as(t, "cam").mutation(api.aiPlans.connections.disconnect, { provider: "chatgpt" });
    expect(await menu(t, "cam")).toEqual([]);
  });
});
