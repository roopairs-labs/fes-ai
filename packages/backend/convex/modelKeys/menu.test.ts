import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { api } from "../_generated/api";
import { as, setup, type T } from "./ownKeys.fixtures";
import type { ModelKeyProvider } from "./tables";

/* Which models the menu marks as running on the caller's own key. */

const row = (slug: string, { enabled = true, imageOutput = false } = {}) => ({
  slug,
  displayName: slug,
  company: "Maker",
  modelName: slug,
  capabilities: {
    vision: true, files: false, audio: false, reasoning: true, tools: true, imageOutput, contextLength: 128_000,
  },
  enabled,
  createdAt: 0,
  updatedAt: 0,
});

async function seed(t: T, userId: string, providers: ModelKeyProvider[]) {
  await t.run(async (ctx) => {
    for (const provider of providers) {
      await ctx.db.insert("userModelKeys", {
        userId, provider, keyCipher: "sealed", last4: "0000", status: "valid", createdAt: 0,
      });
    }
    for (const model of [
      row("openai/gpt-5.4"),
      row("anthropic/claude-sonnet-5.6"),
      row("google/gemini-3-pro"),
      row("openai/gpt-image-2", { imageOutput: true }),
      row("openai/gpt-retired", { enabled: false }),
    ]) {
      await ctx.db.insert("models", model);
    }
  });
}

const marked = (t: T, userId: string) => as(t, userId).query(api.modelKeys.menu.list);

beforeEach(() => vi.stubEnv("FES_OWN_KEYS", "openai,anthropic"));
afterEach(() => vi.unstubAllEnvs());

describe("models on the caller's own key", () => {
  test("only those the saved provider makes, never one that paints or is switched off", async () => {
    const t = setup();
    await seed(t, "ann", ["openai"]);
    expect(await marked(t, "ann")).toEqual(["openai/gpt-5.4"]);
  });

  test("an OpenRouter key marks nothing", async () => {
    const t = setup();
    await seed(t, "ann", ["openrouter"]);
    expect(await marked(t, "ann")).toEqual([]);
  });

  test("nobody sees what another person's key answers", async () => {
    const t = setup();
    await seed(t, "ann", ["openai", "anthropic"]);
    expect(await marked(t, "bob")).toEqual([]);
    expect(await t.query(api.modelKeys.menu.list)).toEqual([]);
  });

  test("a provider that is switched off marks nothing", async () => {
    const t = setup();
    await seed(t, "ann", ["openai", "anthropic"]);
    vi.stubEnv("FES_OWN_KEYS", "anthropic");
    expect(await marked(t, "ann")).toEqual(["anthropic/claude-sonnet-5.6"]);
    vi.stubEnv("FES_OWN_KEYS", "");
    expect(await marked(t, "ann")).toEqual([]);
  });
});
