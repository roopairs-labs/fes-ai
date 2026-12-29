/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { consoleText } from "../aiPlans/standIn.fixtures";
import {
  DIRECT,
  KEYS,
  keysOf,
  providersSay,
  setup,
  storedKeys,
  stubKeyEnv,
  type Answer,
  type Direct,
} from "./ownKeys.fixtures";

/* Saving your own OpenAI or Anthropic key, checked against made-up providers
   (ownKeys.fixtures.ts). */

const NAMES: Record<Direct, string> = { openai: "OpenAI", anthropic: "Anthropic" };
const PAGES: Record<Direct, string> = {
  openai: "platform.openai.com/api-keys",
  anthropic: "platform.claude.com/keys/api-keys",
};
const LISTING: Record<Direct, string> = {
  openai: "https://api.openai.com/v1/models",
  anthropic: "https://api.anthropic.com/v1/models?limit=1",
};
const NEW_KEY = "sk-" + "test-alice-9999";

/** The answers that mean the provider couldn't be asked. */
const NO_ANSWER: Answer[] = [
  "down",
  "rate_limited",
  "broken",
  "overloaded",
  "blocked_on_the_way",
  "bad_request",
  "page",
  "no_list",
  "endless",
];

let written: () => string;
beforeEach(() => {
  stubKeyEnv();
  written = consoleText();
});
afterEach(() => {
  const logged = written();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  for (const key of [...Object.values(KEYS), NEW_KEY]) expect(logged).not.toContain(key);
});

/** What a refused call tells the person. It never holds a key. */
async function refusal(call: Promise<unknown>): Promise<string> {
  const said = await call.then(
    () => "",
    (error: { data?: unknown; message: string }) => `${String(error.data)} ${error.message}`,
  );
  expect(said).not.toBe("");
  for (const key of [...Object.values(KEYS), NEW_KEY]) expect(said).not.toContain(key);
  return said;
}

/** Alice, with a working key of this provider's. */
async function saved(provider: Direct) {
  providersSay("valid");
  const t = setup();
  const alice = keysOf(t, "alice", provider);
  await alice.save();
  return { t, alice };
}

describe.each(DIRECT)("an %s key", (provider) => {
  const name = NAMES[provider];

  test("one the provider accepts is saved, after one free request", async () => {
    const sent = providersSay("valid");
    const t = setup();
    const alice = keysOf(t, "alice", provider);

    const view = await alice.save(`  ${KEYS[provider]}\n`);
    const settings = await alice.settings();

    expect(sent).toEqual([
      expect.objectContaining({ url: LISTING[provider], method: "GET" }),
    ]);
    expect(sent[0]!.headers.authorization).toBe(`Bearer ${KEYS[provider]}`);
    expect(sent[0]!.headers["anthropic-version"]).toBe(provider === "anthropic" ? "2026-10-21" : undefined);
    expect(view).toMatchObject({ provider, last4: KEYS[provider].slice(-4), status: "valid" });
    expect(settings?.key).toEqual(view);
    expect(settings?.providers).toEqual(["openrouter", "openai", "anthropic"]);
    expect(JSON.stringify([view, settings])).not.toContain(KEYS[provider]);
    const [row] = await storedKeys(t);
    expect(row!.keyCipher).not.toContain(KEYS[provider]);
  });

  test("one the provider turns down is never saved, and the message says where to get another", async () => {
    const { t, alice } = await saved(provider);
    providersSay("unknown_key");
    const before = await storedKeys(t);

    const said = await refusal(alice.save(NEW_KEY));
    expect(said).toContain(`${name} didn't accept that key. Copy a fresh one from ${PAGES[provider]}.`);
    expect(await storedKeys(t)).toEqual(before);
  });

  test("a real key that can't list models isn't saved, and isn't called wrong", async () => {
    providersSay(provider === "openai" ? "cannot_list" : "needs_workspace");
    const t = setup();

    const said = await refusal(keysOf(t, "alice", provider).save());
    expect(said).toContain("list models");
    expect(said).toContain(PAGES[provider]);
    expect(said).not.toContain("didn't accept");
    expect(await storedKeys(t)).toEqual([]);
  });

  test.each(NO_ANSWER)("with no answer (%s), it is saved as not checked", async (answer) => {
    providersSay(answer);
    const t = setup();
    const alice = keysOf(t, "alice", provider);

    expect(await alice.save()).toMatchObject({ status: "unverified" });
    expect((await alice.settings())?.key?.verifiedAt).toBeUndefined();
    expect(await refusal(alice.recheck())).toContain(`Couldn't reach ${name} to check your key.`);
    expect((await alice.settings())?.key?.status).toBe("unverified");
  });

  test("a provider with no models to list accepted the key", async () => {
    vi.stubGlobal("fetch", async () => Response.json({ data: [] }));
    expect(await keysOf(setup(), "alice", provider).save()).toMatchObject({ status: "valid" });
  });

  test.each(["down", "page", "no_list", "endless"] as const)("with no answer (%s), a working key is kept", async (answer) => {
    const { t, alice } = await saved(provider);
    providersSay(answer);
    const before = await storedKeys(t);

    const said = await refusal(alice.save(NEW_KEY));
    expect(said).toContain(`Couldn't reach ${name} to check that key, so we kept your current one.`);
    expect(await storedKeys(t)).toEqual(before);
  });

  test("Check again settles a key saved while the provider was down", async () => {
    providersSay("down");
    const t = setup();
    const alice = keysOf(t, "alice", provider);
    await alice.save();

    providersSay("valid");
    expect(await alice.recheck()).toMatchObject({ status: "valid" });

    providersSay("unknown_key");
    expect(await alice.recheck()).toMatchObject({ status: "invalid" });
  });

  test("Check again on a key that can't list models marks it and says why", async () => {
    providersSay("down");
    const t = setup();
    const alice = keysOf(t, "alice", provider);
    await alice.save();

    providersSay(provider === "openai" ? "cannot_list" : "needs_workspace");
    expect(await refusal(alice.recheck())).toContain("list models");
    expect((await alice.settings())?.key?.status).toBe("invalid");
  });

  test("a new key replaces the old one, and Remove leaves nothing", async () => {
    const { t, alice } = await saved(provider);
    expect(await alice.save(NEW_KEY)).toMatchObject({ last4: "9999", status: "valid" });
    expect(await storedKeys(t)).toHaveLength(1);

    await alice.remove();
    expect(await storedKeys(t)).toEqual([]);
    expect(await refusal(alice.recheck())).toContain(`There's no saved key to check for ${name}.`);
  });

  /** Saves a key, and removes what's there while the provider is still asked. */
  async function removedMeanwhile(alice: ReturnType<typeof keysOf>) {
    let answer!: (response: Response) => void;
    const asked = new Promise<void>((resolve) => {
      vi.stubGlobal("fetch", () => {
        resolve();
        return new Promise<Response>((done) => (answer = done));
      });
    });
    const said = refusal(alice.save(NEW_KEY));
    await asked;
    await alice.remove();
    answer(Response.json({ data: [] }));
    return await said;
  }

  test("a key removed while its replacement is checked stays removed, and can be added again", async () => {
    const { t, alice } = await saved(provider);
    expect(await removedMeanwhile(alice)).toContain(`You removed your ${name} key while we checked the new one, so we didn't save it.`);
    expect(await storedKeys(t)).toEqual([]);

    providersSay("valid");
    expect(await alice.save(NEW_KEY)).toMatchObject({ last4: "9999", status: "valid" });
  });

  test("Remove also wins over a first key that another tab saved meanwhile", async () => {
    const t = setup();
    expect(await removedMeanwhile(keysOf(t, "alice", provider))).toContain("so we didn't save it.");
    expect(await storedKeys(t)).toEqual([]);
  });

  test("somebody else's Remove, or one for another provider, doesn't stop it", async () => {
    const { t, alice } = await saved(provider);
    const other = DIRECT.find((one) => one !== provider)!;
    vi.stubGlobal("fetch", async () => {
      await keysOf(t, "bob", provider).remove();
      await keysOf(t, "alice", other).remove();
      return Response.json({ data: [] });
    });
    expect(await alice.save(NEW_KEY)).toMatchObject({ last4: "9999", status: "valid" });
  });

  test("what was pasted wrong is named for this provider, and nothing is asked", async () => {
    const sent = providersSay("valid");
    const alice = keysOf(setup(), "alice", provider);

    expect(await refusal(alice.save("   "))).toContain(`Paste your ${name} key first.`);
    expect(await refusal(alice.save("two words"))).toContain(`Copy it again from ${PAGES[provider]}.`);
    expect(await refusal(alice.save("k".repeat(513)))).toContain(PAGES[provider]);
    expect(sent).toEqual([]);
  });

  test("nobody else sees, checks, replaces or removes it", async () => {
    const { t, alice } = await saved(provider);
    const before = await storedKeys(t);
    const bob = keysOf(t, "bob", provider);
    const sent = providersSay("valid");

    expect((await bob.settings())?.key).toBeNull();
    expect(await refusal(bob.recheck())).toContain("no saved key");
    await bob.remove();
    expect(sent).toEqual([]);
    expect(await storedKeys(t)).toEqual(before);

    await bob.save(NEW_KEY);
    expect((await alice.settings())?.key?.last4).toBe(KEYS[provider].slice(-4));
    await bob.remove();
    expect(await storedKeys(t)).toEqual(before);
  });
});

test("the providers share one count of checks a minute", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const sent = providersSay("valid");
  const t = setup();
  for (let i = 0; i < 4; i += 1) {
    await keysOf(t, "alice", "openrouter").save();
    await keysOf(t, "alice", "openai").save();
    await keysOf(t, "alice", "anthropic").save();
  }

  for (const provider of DIRECT) {
    const said = await refusal(keysOf(t, "alice", provider).save());
    expect(said).toContain("Too many key checks. Please wait a minute.");
  }
  expect(sent).toHaveLength(12);
});

describe("FES_OWN_KEYS", () => {
  test.each(["", "   ", "openrouter", "gemini"])("set to %j, neither new provider is on", async (setting) => {
    vi.stubEnv("FES_OWN_KEYS", setting);
    const sent = providersSay("valid");
    const t = setup();

    for (const provider of DIRECT) {
      const alice = keysOf(t, "alice", provider);
      expect(await alice.settings()).toBeNull();
      for (const call of [alice.save(), alice.recheck()]) {
        expect(await refusal(call)).toContain(`Your own ${NAMES[provider]} key isn't switched on here yet.`);
      }
    }
    expect(sent).toEqual([]);
    expect(await storedKeys(t)).toEqual([]);
    expect(await t.run((ctx) => ctx.db.query("modelKeyQuota").collect())).toEqual([]);
  });

  test("the OpenRouter key isn't behind it", async () => {
    vi.stubEnv("FES_OWN_KEYS", undefined);
    providersSay("valid");
    const alice = keysOf(setup(), "alice", "openrouter");

    expect(await alice.save()).toMatchObject({ status: "valid" });
    expect(await alice.recheck()).toMatchObject({ status: "valid" });
    expect((await alice.settings())?.providers).toEqual(["openrouter"]);
  });

  test("names each provider on its own, however it is typed", async () => {
    vi.stubEnv("FES_OWN_KEYS", " Anthropic ");
    providersSay("valid");
    const t = setup();

    expect((await keysOf(t, "alice", "openrouter").settings())?.providers).toEqual(["openrouter", "anthropic"]);
    expect(await keysOf(t, "alice", "anthropic").save()).toMatchObject({ status: "valid" });
    expect(await refusal(keysOf(t, "alice", "openai").save())).toContain("isn't switched on");
  });

  test.each(DIRECT)("switched off, a saved %s key can still be removed", async (provider) => {
    const { t, alice } = await saved(provider);
    vi.stubEnv("FES_OWN_KEYS", "");

    await alice.remove();
    expect(await storedKeys(t)).toEqual([]);
  });
});
