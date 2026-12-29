/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import type { ActionCtx } from "./_generated/server";
import { decryptSecret, encryptSecret } from "./inference/crypto";
import schema from "./schema";
import {
  pickOpenRouterKey,
  resolveOpenRouterKey,
  type StoredUserKey,
} from "./modelKeys/resolve";

const modules = import.meta.glob("./**/*.ts");
const alice = {
  subject: "alice",
  issuer: "https://test.fes.ai",
  tokenIdentifier: "https://test.fes.ai|alice",
};
// Fakes, split so the secret scan doesn't read them as real keys.
const ALICE_KEY = "sk-or-" + "test-alice-0001";
const NEW_KEY = "sk-or-" + "test-alice-0002";
const DEPLOYMENT_KEY = "sk-or-" + "test-deployment";

function randomKeyB64(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...bytes));
}

/* OpenRouter's key info endpoint answering a fixed way. */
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

/* The resolver runs inside actions; convex-test has no bare ActionCtx, so
   route its two calls through the test harness. */
function actionCtx(t: ReturnType<typeof convexTest>): ActionCtx {
  return { runQuery: t.query, runMutation: t.mutation } as unknown as ActionCtx;
}

beforeEach(() => {
  vi.stubEnv("MODEL_KEY_ENCRYPTION_KEY", randomKeyB64());
  vi.stubEnv("MCP_ENCRYPTION_KEY", randomKeyB64());
  vi.stubEnv("OPENROUTER_API_KEY", "");
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("pickOpenRouterKey", () => {
  const valid: StoredUserKey = { status: "valid", apiKey: ALICE_KEY };
  const cases: {
    name: string;
    userKey: StoredUserKey | null;
    deploymentKey: string | undefined;
    expected: ReturnType<typeof pickOpenRouterKey>;
  }[] = [
    {
      name: "valid user key beats the deployment key",
      userKey: valid,
      deploymentKey: DEPLOYMENT_KEY,
      expected: { ok: true, apiKey: ALICE_KEY, source: "user" },
    },
    {
      name: "valid user key works with no deployment key",
      userKey: valid,
      deploymentKey: undefined,
      expected: { ok: true, apiKey: ALICE_KEY, source: "user" },
    },
    {
      name: "invalid user key falls back to the deployment key",
      userKey: { status: "invalid" },
      deploymentKey: DEPLOYMENT_KEY,
      expected: { ok: true, apiKey: DEPLOYMENT_KEY, source: "deployment" },
    },
    {
      name: "invalid user key and no deployment key asks for a new key",
      userKey: { status: "invalid" },
      deploymentKey: undefined,
      expected: { ok: false, problem: "key_invalid" },
    },
    {
      name: "unverified user key and no deployment key asks for a check",
      userKey: { status: "unverified" },
      deploymentKey: undefined,
      expected: { ok: false, problem: "key_unverified" },
    },
    {
      name: "no user key uses the deployment key",
      userKey: null,
      deploymentKey: DEPLOYMENT_KEY,
      expected: { ok: true, apiKey: DEPLOYMENT_KEY, source: "deployment" },
    },
    {
      name: "no key anywhere asks the user to add one",
      userKey: null,
      deploymentKey: undefined,
      expected: { ok: false, problem: "no_key" },
    },
  ];
  for (const { name, userKey, deploymentKey, expected } of cases) {
    test(name, () => {
      expect(pickOpenRouterKey({ userKey, deploymentKey })).toEqual(expected);
    });
  }
});

describe("model key encryption", () => {
  test("round-trips and never stores the plaintext", async () => {
    const cipher = await encryptSecret(ALICE_KEY, "modelKeys");
    expect(cipher).not.toContain(ALICE_KEY);
    expect(await decryptSecret(cipher, "modelKeys")).toBe(ALICE_KEY);
  });

  test("uses its own key, separate from MCP secrets", async () => {
    const cipher = await encryptSecret(ALICE_KEY, "modelKeys");
    await expect(decryptSecret(cipher, "mcp")).rejects.toThrow();
  });
});

describe("saving and resolving a user key", () => {
  test("the key never comes back to the client", async () => {
    openRouterSays("valid");
    const t = convexTest(schema, modules);
    const as = t.withIdentity(alice);

    const saved = await as.action(api.modelKeys.manage.save, {
      provider: "openrouter",
      apiKey: `  ${ALICE_KEY}\n`,
    });
    const settings = await as.query(api.modelKeys.manage.settings, {
      provider: "openrouter",
    });

    for (const result of [saved, settings]) {
      expect(JSON.stringify(result)).not.toContain(ALICE_KEY);
    }
    expect(settings?.key).toMatchObject({ last4: "0001", status: "valid" });
    const rows = await t.run((ctx) => ctx.db.query("userModelKeys").collect());
    expect(rows).toHaveLength(1);
    expect(rows[0]!.keyCipher).not.toContain(ALICE_KEY);
  });

  test("a valid saved key serves alice's turns, with no deployment key", async () => {
    openRouterSays("valid");
    const t = convexTest(schema, modules);
    await t
      .withIdentity(alice)
      .action(api.modelKeys.manage.save, {
        provider: "openrouter",
        apiKey: ALICE_KEY,
      });

    expect(await resolveOpenRouterKey(actionCtx(t), "alice")).toEqual({
      ok: true,
      apiKey: ALICE_KEY,
      source: "user",
    });
    expect(await resolveOpenRouterKey(actionCtx(t), "bob")).toEqual({
      ok: false,
      problem: "no_key",
    });
  });

  test("a key OpenRouter rejects is not saved", async () => {
    openRouterSays("invalid");
    const t = convexTest(schema, modules);
    const as = t.withIdentity(alice);

    await expect(
      as.action(api.modelKeys.manage.save, {
        provider: "openrouter",
        apiKey: ALICE_KEY,
      }),
    ).rejects.toThrow(/didn't accept/);
    const settings = await as.query(api.modelKeys.manage.settings, {
      provider: "openrouter",
    });
    expect(settings?.key).toBeNull();
  });

  test("a key saved while OpenRouter was down is checked on first use", async () => {
    openRouterSays("down");
    const t = convexTest(schema, modules);
    const as = t.withIdentity(alice);
    await as.action(api.modelKeys.manage.save, {
      provider: "openrouter",
      apiKey: ALICE_KEY,
    });
    expect(await resolveOpenRouterKey(actionCtx(t), "alice")).toEqual({
      ok: false,
      problem: "key_unverified",
    });

    openRouterSays("valid");
    expect(await resolveOpenRouterKey(actionCtx(t), "alice")).toMatchObject({
      ok: true,
      source: "user",
    });
    const settings = await as.query(api.modelKeys.manage.settings, {
      provider: "openrouter",
    });
    expect(settings?.key?.status).toBe("valid");
  });

  describe("pasting a new key over a saved one", () => {
    async function savedKey() {
      openRouterSays("valid");
      const as = convexTest(schema, modules).withIdentity(alice);
      const save = (apiKey: string) =>
        as.action(api.modelKeys.manage.save, { provider: "openrouter", apiKey });
      const key = async () =>
        (await as.query(api.modelKeys.manage.settings, { provider: "openrouter" }))?.key;
      await save(ALICE_KEY);
      return { as, save, key };
    }

    test("the new one takes over once OpenRouter accepts it", async () => {
      const { save, key } = await savedKey();
      await save(NEW_KEY);
      expect(await key()).toMatchObject({ last4: "0002", status: "valid" });
    });

    test.each([
      { answer: "down", says: /Couldn't reach OpenRouter.*kept your current one/ },
      { answer: "invalid", says: /didn't accept that key/ },
    ] as const)("a working one stays when OpenRouter says $answer", async ({ answer, says }) => {
      const { save, key } = await savedKey();
      const before = await key();
      openRouterSays(answer);
      await expect(save(NEW_KEY)).rejects.toThrow(says);
      expect(await key()).toEqual(before);
    });

    const page = (status: number) =>
      new Response("<html>Back soon</html>", { status, headers: { "content-type": "text/html" } });
    test.each<[string, () => Response]>([
      ["a page", () => page(200)],
      ["an answer without the key's details", () => Response.json({ status: "ok" })],
      ["an answer with empty details", () => Response.json({ data: {} })],
      ["an answer with a list for details", () => Response.json({ data: [] })],
      ["an answer with a blank label", () => Response.json({ data: { label: "" } })],
      ["an answer with a number for its label", () => Response.json({ data: { label: 42, is_management_key: "true" } })],
      ["an answer with text for a yes or no", () => Response.json({ data: { label: "sk-or-...0002", is_management_key: "true" } })],
      ["a page that blocks the way", () => page(403)],
      ["someone else's refusal", () => Response.json({ error: "proxy access policy" }, { status: 403 })],
      ["someone else's refusal with a message", () => Response.json({ error: { message: "Blocked by policy." } }, { status: 403 })],
    ])("%s says nothing about a key", async (_name, answer) => {
      const { as, save, key } = await savedKey();
      const before = await key();
      vi.stubGlobal("fetch", async () => answer());
      await expect(save(NEW_KEY)).rejects.toThrow(/Couldn't reach OpenRouter.*kept your current one/);
      await expect(as.action(api.modelKeys.manage.recheck, { provider: "openrouter" })).rejects.toThrow(/Couldn't reach OpenRouter/);
      expect(await key()).toEqual(before);

      await as.mutation(api.modelKeys.manage.remove, { provider: "openrouter" });
      await save(NEW_KEY);
      expect(await key()).toMatchObject({ last4: "0002", status: "unverified" });
    });

    test("a refusal in OpenRouter's own words still turns it down", async () => {
      const { save } = await savedKey();
      vi.stubGlobal("fetch", async () => Response.json({ error: { code: 403, message: "No." } }, { status: 403 }));
      await expect(save(NEW_KEY)).rejects.toThrow(/didn't accept that key/);
    });

    test("one that doesn't work is replaced even when OpenRouter is down", async () => {
      const { as, save, key } = await savedKey();
      openRouterSays("invalid");
      await as.action(api.modelKeys.manage.recheck, { provider: "openrouter" });
      openRouterSays("down");
      await save(NEW_KEY);
      expect(await key()).toMatchObject({ last4: "0002", status: "unverified" });
    });

    test("one that started working during the check stays", async () => {
      const { as, save, key } = await savedKey();
      await as.mutation(api.modelKeys.manage.remove, { provider: "openrouter" });
      let giveUp: (() => void) | undefined;
      vi.stubGlobal("fetch", () =>
        new Promise((_, reject) => {
          giveUp = () => reject(new TypeError("network down"));
        }),
      );
      const slow = save(NEW_KEY);
      await vi.waitFor(() => expect(giveUp).toBeDefined());

      openRouterSays("valid");
      await save(ALICE_KEY);
      giveUp!();
      await expect(slow).rejects.toThrow(/kept your current one/);
      expect(await key()).toMatchObject({ last4: "0001", status: "valid" });
    });
  });

  describe("how often one person can have a key checked", () => {
    const NONE_LEFT = "Too many key checks. Please wait a minute.";
    const ben = { ...alice, subject: "ben", tokenIdentifier: "https://test.fes.ai|ben" };

    function person(t: ReturnType<typeof convexTest>, who: typeof alice) {
      const as = t.withIdentity(who);
      return {
        save: (apiKey = ALICE_KEY) => as.action(api.modelKeys.manage.save, { provider: "openrouter", apiKey }),
        checkAgain: () => as.action(api.modelKeys.manage.recheck, { provider: "openrouter" }),
      };
    }

    async function times(count: number, call: () => Promise<unknown>) {
      for (let i = 0; i < count; i += 1) await call();
    }

    test("saving and Check again share 12 a minute", async () => {
      vi.useFakeTimers({ toFake: ["Date"] });
      const asked = openRouterSays("valid");
      const t = convexTest(schema, modules);
      const { save, checkAgain } = person(t, alice);
      await times(6, save);
      await times(6, checkAgain);
      expect(asked).toHaveBeenCalledTimes(12);

      await expect(save()).rejects.toThrow(NONE_LEFT);
      await expect(checkAgain()).rejects.toThrow(NONE_LEFT);
      expect(asked).toHaveBeenCalledTimes(12);
      expect(await person(t, ben).save()).toMatchObject({ status: "valid" });

      vi.advanceTimersByTime(60_000);
      expect(await save()).toMatchObject({ status: "valid" });
    });

    test("only a try that asks OpenRouter counts", async () => {
      const asked = openRouterSays("valid");
      const { save, checkAgain } = person(convexTest(schema, modules), alice);
      await times(12, () => expect(save("two words")).rejects.toThrow("has spaces in it"));
      await times(12, () => expect(checkAgain()).rejects.toThrow("no saved key"));
      expect(asked).not.toHaveBeenCalled();
      expect(await save()).toMatchObject({ status: "valid" });
    });

    test("a chat's own check doesn't count, and still works when none are left", async () => {
      const t = convexTest(schema, modules);
      const { save, checkAgain } = person(t, alice);
      const chat = () => resolveOpenRouterKey(actionCtx(t), "alice");
      openRouterSays("down");
      await save();
      await times(3, chat);
      await times(11, () => expect(checkAgain()).rejects.toThrow("Couldn't reach OpenRouter"));
      await expect(checkAgain()).rejects.toThrow(NONE_LEFT);

      openRouterSays("valid");
      expect(await chat()).toMatchObject({ ok: true, source: "user" });
    });
  });

  test("a revoked key falls back to the deployment key when there is one", async () => {
    openRouterSays("valid");
    const t = convexTest(schema, modules);
    const as = t.withIdentity(alice);
    await as.action(api.modelKeys.manage.save, {
      provider: "openrouter",
      apiKey: ALICE_KEY,
    });
    openRouterSays("invalid");
    await as.action(api.modelKeys.manage.recheck, { provider: "openrouter" });

    expect(await resolveOpenRouterKey(actionCtx(t), "alice")).toEqual({
      ok: false,
      problem: "key_invalid",
    });
    vi.stubEnv("OPENROUTER_API_KEY", DEPLOYMENT_KEY);
    expect(await resolveOpenRouterKey(actionCtx(t), "alice")).toEqual({
      ok: true,
      apiKey: DEPLOYMENT_KEY,
      source: "deployment",
    });
  });

  describe("OpenRouter can't be reached about an invalid key", () => {
    async function invalidKey() {
      vi.useFakeTimers({ toFake: ["Date"] });
      const t = convexTest(schema, modules);
      const as = t.withIdentity(alice);
      openRouterSays("valid");
      await as.action(api.modelKeys.manage.save, { provider: "openrouter", apiKey: ALICE_KEY });
      openRouterSays("invalid");
      await as.action(api.modelKeys.manage.recheck, { provider: "openrouter" });
      vi.setSystemTime(Date.now() + 2 * 60_000);
      return { t, as };
    }

    test("it is asked about once a minute, not on every message", async () => {
      const { t } = await invalidKey();
      const keyInfo = openRouterSays("down");

      for (let message = 0; message < 3; message += 1) {
        expect(await resolveOpenRouterKey(actionCtx(t), "alice")).toEqual({
          ok: false,
          problem: "key_invalid",
        });
      }
      expect(keyInfo).toHaveBeenCalledTimes(1);

      openRouterSays("valid");
      vi.setSystemTime(Date.now() + 2 * 60_000);
      expect(await resolveOpenRouterKey(actionCtx(t), "alice")).toMatchObject({
        ok: true,
        source: "user",
      });
    });

    test("a check that got no answer doesn't undo a newer one", async () => {
      const { t, as } = await invalidKey();
      let giveUp: (() => void) | undefined;
      vi.stubGlobal("fetch", () =>
        new Promise((_, reject) => {
          giveUp = () => reject(new TypeError("network down"));
        }),
      );
      const message = resolveOpenRouterKey(actionCtx(t), "alice");
      await vi.waitFor(() => expect(giveUp).toBeDefined());

      openRouterSays("valid");
      await as.action(api.modelKeys.manage.recheck, { provider: "openrouter" });
      giveUp!();
      await message;

      const settings = await as.query(api.modelKeys.manage.settings, { provider: "openrouter" });
      expect(settings?.key?.status).toBe("valid");
    });
  });

  test("removing the key leaves nothing behind", async () => {
    openRouterSays("valid");
    const t = convexTest(schema, modules);
    const as = t.withIdentity(alice);
    await as.action(api.modelKeys.manage.save, {
      provider: "openrouter",
      apiKey: ALICE_KEY,
    });
    await as.mutation(api.modelKeys.manage.remove, { provider: "openrouter" });

    const rows = await t.run((ctx) => ctx.db.query("userModelKeys").collect());
    expect(rows).toHaveLength(0);
  });
});
