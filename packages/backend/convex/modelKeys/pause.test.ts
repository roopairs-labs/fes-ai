import { RetryError } from "ai";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { api, internal } from "../_generated/api";
import { setOwnConnections, workspace } from "../aiPlans/controls.fixtures";
import { actionCtx } from "../aiPlans/standIn.fixtures";
import { freeJobsUsedUp } from "../freeTier/jobs";
import { resolveDirectRoute } from "./direct";
import { as, KEYS, keysOf, providersSay, setup, storedKeys, stubKeyEnv, type T } from "./ownKeys.fixtures";
import { resolveOpenRouterKey, savedKeyProblem } from "./resolve";
import { heldKeyOf, keyFetch } from "./running";
import { ownKeyFor } from "./sentOn";
import type { ModelKeyProvider } from "./tables";
import { companyKeyChoiceForSend } from "../workspaceModelKeys/funding";

/* Pause and the workspace's own setting, for a saved key. */

const SHARED_KEY = "sk-or-" + "test-shared";
const SLUG = "openai/gpt-5.4";

const listModel = (t: T, slug = SLUG) =>
  t.run((ctx) =>
    ctx.db.insert("models", {
      slug, displayName: slug, company: "OpenAI", modelName: slug, enabled: true, createdAt: 0, updatedAt: 0,
      capabilities: {
        vision: true, files: false, audio: false, reasoning: true, tools: true, imageOutput: false,
        contextLength: 128_000,
      },
    }),
  );

async function save(t: T, who: string, ...providers: ModelKeyProvider[]) {
  providersSay("valid");
  for (const provider of providers) await keysOf(t, who, provider).save();
}

const pause = (t: T, provider: ModelKeyProvider, paused = true, who = "ann") =>
  as(t, who).mutation(api.modelKeys.manage.setPaused, { provider, paused });
const state = (t: T, who = "ann") => as(t, who).query(api.modelKeys.menu.state, {});
const marked = (t: T, who = "ann") => as(t, who).query(api.modelKeys.menu.list, {});
const direct = (t: T, userId = "ann") => resolveDirectRoute(actionCtx(t), { userId, slug: SLUG });
const openRouter = (t: T, userId = "ann") => resolveOpenRouterKey(actionCtx(t), userId);
const freeTier = async (t: T) =>
  (await as(t, "ann").query(api.freeTier.usage.status, { day: "2026-12-29" }))?.active;

beforeEach(() => {
  stubKeyEnv();
  vi.stubEnv("OPENROUTER_API_KEY", SHARED_KEY);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("a paused OpenAI key", () => {
  test("is refused for its models rather than moved to another key, and isn't decrypted", async () => {
    const t = setup();
    await listModel(t);
    await save(t, "ann", "openai", "openrouter");
    await pause(t, "openai");
    const decrypt = vi.spyOn(crypto.subtle, "decrypt");
    expect(await direct(t)).toEqual({ ok: false, problem: "key_paused", provider: "openai" });
    expect(decrypt).not.toHaveBeenCalled();
    expect(await marked(t)).toEqual([]);
    expect(await state(t)).toMatchObject({ held: [{ slug: SLUG, provider: "openai", reason: "paused" }] });
  });

  test("works again after Resume, with the key it had", async () => {
    const t = setup();
    await listModel(t);
    await save(t, "ann", "openai");
    const [before] = await storedKeys(t);
    await pause(t, "openai");
    expect((await keysOf(t, "ann", "openai").settings())?.key).toMatchObject({ paused: true });
    await pause(t, "openai", false);
    expect(await direct(t)).toMatchObject({ ok: true, route: { apiKey: KEYS.openai } });
    expect((await storedKeys(t))[0]!.keyCipher).toBe(before!.keyCipher);
    expect((await keysOf(t, "ann", "openai").settings())?.key).not.toHaveProperty("paused");
  });

  test("leaves a model it never answered where it was", async () => {
    const t = setup();
    await save(t, "ann", "openai");
    await pause(t, "openai");
    expect(await direct(t)).toBeNull();
  });

  test("is only ever the caller's own", async () => {
    const t = setup();
    await listModel(t);
    await save(t, "ann", "openai");
    await pause(t, "openai", true, "bob");
    expect(await direct(t)).toMatchObject({ ok: true });
  });

  test("stays paused when another tab replaces it, and can be removed", async () => {
    const t = setup();
    await save(t, "ann", "openai");
    await pause(t, "openai");
    await keysOf(t, "ann", "openai").save("sk-proj-" + "test-alice-0009");
    expect((await keysOf(t, "ann", "openai").settings())?.key).toMatchObject({ last4: "0009", paused: true });
    await keysOf(t, "ann", "openai").remove();
    expect(await storedKeys(t)).toEqual([]);
  });

  test("isn't sent to its provider by Check again", async () => {
    const t = setup();
    await save(t, "ann", "openai");
    await pause(t, "openai");
    const sent = providersSay("valid");
    await expect(keysOf(t, "ann", "openai").recheck()).rejects.toThrow("Resume your OpenAI key");
    expect(sent).toEqual([]);
  });
});

describe("a paused OpenRouter key", () => {
  test("behaves as if it weren't saved", async () => {
    const t = setup();
    await save(t, "ann", "openrouter");
    expect(await openRouter(t)).toMatchObject({ ok: true, source: "user" });
    expect(await freeTier(t)).toBe(false);
    expect(await state(t)).toMatchObject({ onOpenRouterKey: true });

    await pause(t, "openrouter");
    expect(await openRouter(t)).toEqual({ ok: true, apiKey: SHARED_KEY, source: "deployment" });
    expect(await freeTier(t)).toBe(true);
    expect(await state(t)).toMatchObject({ onOpenRouterKey: false });
    await t.run(async (ctx) => {
      for (let count = 0; count < 100; count++) {
        await ctx.runMutation(internal.freeTier.jobs.claimFreeJob, { userId: "ann", job: "title" });
      }
      expect(await freeJobsUsedUp(ctx, { userId: "ann", job: "title" })).toBe(true);
    });
  });

  test("says it is paused where nothing else can answer", async () => {
    const t = setup();
    await save(t, "ann", "openrouter");
    await pause(t, "openrouter");
    vi.stubEnv("OPENROUTER_API_KEY", "");
    expect(await openRouter(t)).toEqual({ ok: false, problem: "key_paused" });
    expect(await savedKeyProblem(actionCtx(t), "ann")).toBe("key_paused");
  });
});

describe("a workspace that doesn't allow people's own keys", () => {
  async function switchedOff() {
    const t = setup();
    await workspace(t, { olive: "owner", ann: "member" });
    await listModel(t);
    await save(t, "ann", "openai", "openrouter");
    await setOwnConnections(t, "olive", false);
    return t;
  }

  test("uses a member's saved keys no more, and deletes nothing", async () => {
    const t = await switchedOff();
    expect(await direct(t)).toEqual({ ok: false, problem: "key_workspace_off", provider: "openai" });
    expect(await openRouter(t)).toMatchObject({ source: "deployment" });
    expect(await marked(t)).toEqual([]);
    expect(await state(t)).toMatchObject({ workspaceOff: true, onOpenRouterKey: false });
    expect(await storedKeys(t)).toHaveLength(2);
    expect(await keysOf(t, "ann", "openai").settings()).toMatchObject({ workspaceOff: true });

    await setOwnConnections(t, "olive", true);
    expect(await direct(t)).toMatchObject({ ok: true });
  });

  test("a member can't save or check a key, and nothing is sent to the provider", async () => {
    const t = await switchedOff();
    const sent = providersSay("valid");
    await expect(keysOf(t, "ann", "anthropic").save()).rejects.toThrow("Your workspace turned off");
    await expect(keysOf(t, "ann", "openai").recheck()).rejects.toThrow("Your workspace turned off");
    expect(sent).toEqual([]);
    expect(await storedKeys(t)).toHaveLength(2);
  });

  test("a save that was being checked when it was switched off saves nothing", async () => {
    const t = setup();
    await workspace(t, { olive: "owner", ann: "member" });
    vi.stubGlobal("fetch", async () => {
      await setOwnConnections(t, "olive", false);
      return Response.json({ data: [] });
    });
    await expect(keysOf(t, "ann", "openai").save()).rejects.toThrow("Your workspace turned off");
    expect(await storedKeys(t)).toEqual([]);
  });

  test("Remove still works", async () => {
    const t = await switchedOff();
    await keysOf(t, "ann", "openai").remove();
    expect(await storedKeys(t)).toHaveLength(1);
  });
});

describe("the menu and what a send saves", () => {
  test.each<[string, (t: T) => Promise<unknown>, boolean]>([
    ["on", async () => {}, true],
    ["paused", (t) => pause(t, "openai"), false],
    ["turned off by the workspace", (t) => setOwnConnections(t, "olive", false), false],
  ])("agree while the key is %s", async (_, change, used) => {
    const t = setup();
    await workspace(t, { olive: "owner", ann: "member" });
    await listModel(t);
    await save(t, "ann", "openai");
    await change(t);
    expect(await marked(t)).toEqual(used ? [SLUG] : []);
    expect(await t.run((ctx) => ownKeyFor(ctx, "ann", SLUG))).toBe(used ? "openai" : null);
  });
});

describe("where the workspace has a key of its own", () => {
  test.each<[string, (t: T) => Promise<unknown>]>([
    ["paused", (t) => pause(t, "openrouter")],
    ["turned off by the workspace", (t) => setOwnConnections(t, "olive", false)],
  ])("a member whose key is %s sends on the workspace's", async (_, turnOff) => {
    vi.stubEnv("FES_COMPANY_KEY", "on");
    const t = setup();
    const workspaceId = await workspace(t, { olive: "owner", ann: "member" });
    await save(t, "ann", "openrouter");
    const keyId = await t.run((ctx) =>
      ctx.db.insert("workspaceModelKeys", {
        workspaceId, provider: "openrouter", keyCipher: "not-a-cipher", last4: "9999", status: "valid",
        addedByUserId: "olive", addedAt: 1,
      }),
    );
    const chosen = () => t.run((ctx) => companyKeyChoiceForSend(ctx, "ann"));
    expect(await chosen()).toBeNull();
    expect(await state(t)).toMatchObject({ onOpenRouterKey: true, sharedKey: false });

    await turnOff(t);
    expect(await chosen()).toEqual({ workspaceId, keyId });
    expect(await state(t)).toMatchObject({ onOpenRouterKey: false, sharedKey: false });
  });
});

describe("with plans and own keys switched off", () => {
  test("an OpenRouter key is used as ever, whatever was paused or decided before", async () => {
    const t = setup();
    await workspace(t, { olive: "owner", ann: "member" });
    await save(t, "ann", "openrouter");
    await pause(t, "openrouter");
    await setOwnConnections(t, "olive", false);
    vi.stubEnv("FES_OWN_KEYS", "");
    expect(await openRouter(t)).toMatchObject({ source: "user", apiKey: KEYS.openrouter });
    expect(await freeTier(t)).toBe(false);
    const settings = await keysOf(t, "ann", "openrouter").settings();
    expect(Object.keys(settings!).sort()).toEqual(["canStore", "deploymentKey", "key", "providers"]);
    expect(settings!.key).not.toHaveProperty("paused");
  });

  test("the workspace's setting can't be written", async () => {
    const t = setup();
    const workspaceId = await workspace(t, { olive: "owner", ann: "member" });
    vi.stubEnv("FES_OWN_KEYS", "");
    await setOwnConnections(t, "olive", false);
    await t.run(async (ctx) => {
      expect(await ctx.db.get(workspaceId)).not.toHaveProperty("allowOwnConnections");
      expect(await ctx.db.query("workspaceEvents").collect()).toEqual([]);
    });
  });

  test("Pause does nothing", async () => {
    const t = setup();
    await save(t, "ann", "openrouter");
    vi.stubEnv("FES_OWN_KEYS", "");
    await pause(t, "openrouter");
    expect((await storedKeys(t))[0]).not.toHaveProperty("pausedAt");
  });
});

describe("a reply already running on a key", () => {
  const send = vi.fn(async () => new Response("ok"));
  const running = (t: T) => keyFetch(actionCtx(t), { userId: "ann", provider: "openai" }, send);

  beforeEach(() => send.mockClear());

  test("sends nothing more once the key is paused", async () => {
    const t = setup();
    await save(t, "ann", "openai");
    const fetch = running(t);
    await fetch("https://api.openai.com/v1/responses");
    await pause(t, "openai");
    const error = await fetch("https://api.openai.com/v1/responses").catch((caught: unknown) => caught);
    expect(send).toHaveBeenCalledTimes(1);
    expect(heldKeyOf(error)).toEqual({ problem: "key_paused", provider: "openai" });
    expect(heldKeyOf(new RetryError({ message: "x", reason: "errorNotRetryable", errors: [error] }))).not.toBeNull();
    expect(heldKeyOf(new Error("other"))).toBeNull();
  });

  test("sends nothing more once the workspace turns it off", async () => {
    const t = setup();
    await workspace(t, { olive: "owner", ann: "member" });
    await save(t, "ann", "openai");
    const fetch = running(t);
    await setOwnConnections(t, "olive", false);
    await expect(fetch("https://api.openai.com/v1/responses")).rejects.toMatchObject({ hold: "workspace_off" });
    expect(send).not.toHaveBeenCalled();
  });
});
