/// <reference types="vite/client" />
import { getFunctionName } from "convex/server";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { api, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import type { ActionCtx } from "../_generated/server";
import { deliver, userDeleted, WEBHOOK_SECRET } from "../membership/clerkWebhook.fixtures";
import { save } from "./manage";
import { as, keysOf, KEYS, providersSay, setup, storedKeys, stubKeyEnv, type T } from "./ownKeys.fixtures";
import { MODEL_KEY_PROVIDERS } from "./providers";
import type { ModelKeyProvider } from "./tables";

/* What happens to someone's saved keys when they leave, or their account is
   deleted. */

async function team(t: T, people: string[]) {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const workspaceId = await ctx.db.insert("workspaces", { name: "Acme", ownerUserId: people[0]!, createdAt: now, kind: "company" });
    const seats: Record<string, Id<"memberships">> = {};
    for (const [index, userId] of people.entries()) {
      seats[userId] = await ctx.db.insert("memberships", {
        workspaceId, userId, email: `${userId}@acme.test`, role: index === 0 ? "owner" : "member", status: "active", createdAt: now, updatedAt: now,
      });
    }
    return seats;
  });
}

async function saveAll(t: T, who: string) {
  for (const provider of MODEL_KEY_PROVIDERS) await keysOf(t, who, provider).save();
}

const owners = async (t: T) => (await storedKeys(t)).map((row) => row.userId);
const about = (t: T, userId: string) =>
  t.run(async (ctx) => ({
    removals: (await ctx.db.query("modelKeyRemovals").collect()).filter((row) => row.userId === userId),
    quota: (await ctx.db.query("modelKeyQuota").collect()).filter((row) => row.userId === userId),
  }));

const removeSeat = (t: T, by: string, membershipId: Id<"memberships">) =>
  as(t, by).mutation(api.membership.members.remove, { membershipId });
const deleteAccount = async (t: T, who: string) =>
  expect((await deliver(t, userDeleted(who, Date.now()), { id: `msg_${who}` })).status).toBe(200);

/** Saves a key, with something happening while its provider is being asked. */
async function saveDuring(t: T, who: string, provider: ModelKeyProvider, meanwhile: () => Promise<unknown>) {
  let answer = () => {};
  const asked = new Promise<void>((resolve) => {
    vi.stubGlobal("fetch", () => {
      resolve();
      return new Promise<Response>((send) => {
        answer = () => send(Response.json({ data: [{ id: "a-model" }] }));
      });
    });
  });
  const saving = keysOf(t, who, provider).save().then(() => "saved", () => "refused");
  await asked;
  await meanwhile();
  answer();
  return await saving;
}

/** Saves a key, with something happening right before one of the save's own
 *  steps. */
async function saveInterrupted(
  t: T,
  { who, provider, step, meanwhile }: { who: string; provider: ModelKeyProvider; step: string; meanwhile: () => Promise<unknown> },
) {
  const person = as(t, who);
  let reached = false;
  type Run = (ref: Parameters<typeof getFunctionName>[0], args: unknown) => Promise<unknown>;
  const pausing =
    (run: unknown): Run =>
    async (ref, args) => {
      if (getFunctionName(ref) === step) {
        reached = true;
        await meanwhile();
      }
      return await (run as Run)(ref, args);
    };
  const ctx = {
    auth: { getUserIdentity: async () => ({ subject: who, issuer: "https://test.fes.ai", tokenIdentifier: `https://test.fes.ai|${who}` }) },
    runQuery: pausing(person.query),
    runMutation: pausing(person.mutation),
  } as unknown as ActionCtx;
  const { _handler: run } = save as unknown as {
    _handler: (ctx: ActionCtx, args: { provider: ModelKeyProvider; apiKey: string }) => Promise<unknown>;
  };
  const outcome = await run(ctx, { provider, apiKey: KEYS[provider] }).then(() => "saved", () => "refused");
  expect(reached).toBe(true);
  return outcome;
}

const STEPS = [internal.modelKeys.manage.removals, internal.modelKeys.quota.take, internal.modelKeys.manage.storeKey].map(
  (step) => getFunctionName(step),
);
const EVERY_STEP = MODEL_KEY_PROVIDERS.flatMap((provider) => STEPS.map((step) => ({ provider, step })));

beforeEach(() => {
  stubKeyEnv();
  vi.stubEnv("FES_ACCESS_MODE", "invite_only");
  vi.stubEnv("CLERK_WEBHOOK_SECRET", WEBHOOK_SECRET);
  providersSay("valid");
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("when a seat ends", () => {
  test("a removed member's keys go, and a teammate's stay", async () => {
    const t = setup();
    const seats = await team(t, ["ann", "bob"]);
    await saveAll(t, "ann");
    await saveAll(t, "bob");
    await removeSeat(t, "ann", seats.bob!);
    expect(await owners(t)).toEqual(["ann", "ann", "ann"]);
  });

  test("so do the keys of someone who leaves", async () => {
    const t = setup();
    const seats = await team(t, ["ann", "bob"]);
    await saveAll(t, "bob");
    await removeSeat(t, "bob", seats.bob!);
    expect(await owners(t)).toEqual([]);
  });

  test("they go where OpenAI and Anthropic keys are switched off again", async () => {
    const t = setup();
    const seats = await team(t, ["ann", "bob"]);
    await saveAll(t, "bob");
    vi.stubEnv("FES_OWN_KEYS", "");
    await removeSeat(t, "ann", seats.bob!);
    expect(await owners(t)).toEqual([]);
  });

  test("someone let back in can save a key again", async () => {
    const t = setup();
    const seats = await team(t, ["ann", "bob"]);
    await saveAll(t, "bob");
    await removeSeat(t, "ann", seats.bob!);
    await t.run((ctx) => ctx.db.patch(seats.bob!, { status: "active" }));
    await saveAll(t, "bob");
    expect(await owners(t)).toEqual(["bob", "bob", "bob"]);
  });

  test.each(MODEL_KEY_PROVIDERS)("a first %s key that was still being checked isn't saved", async (provider) => {
    const t = setup();
    const seats = await team(t, ["ann", "bob"]);
    expect(await saveDuring(t, "bob", provider, () => removeSeat(t, "ann", seats.bob!))).toBe("refused");
    expect(await owners(t)).toEqual([]);
  });

  test.each(EVERY_STEP)("a $provider key isn't saved when it ends right before $step", async (at) => {
    const t = setup();
    const seats = await team(t, ["ann", "bob"]);
    const meanwhile = () => removeSeat(t, "ann", seats.bob!);
    expect(await saveInterrupted(t, { who: "bob", ...at, meanwhile })).toBe("refused");
    expect(await owners(t)).toEqual([]);
  });

  /* From the check that lets them in onwards. */
  test.each(
    MODEL_KEY_PROVIDERS.flatMap((provider) =>
      ["membership/guard:resolveForAction", ...STEPS.slice(1)].map((step) => ({ provider, step })),
    ),
  )("a $provider key from before isn't saved when they're let back in right before $step", async (at) => {
    const t = setup();
    const seats = await team(t, ["ann", "bob"]);
    const meanwhile = async () => {
      await removeSeat(t, "ann", seats.bob!);
      await t.run((ctx) => ctx.db.patch(seats.bob!, { status: "active" }));
    };
    expect(await saveInterrupted(t, { who: "bob", ...at, meanwhile })).toBe("refused");
    expect(await owners(t)).toEqual([]);
    await keysOf(t, "bob", at.provider).save();
    expect(await owners(t)).toEqual(["bob"]);
  });

  test.each(MODEL_KEY_PROVIDERS.flatMap((provider) => STEPS.slice(1).map((step) => ({ provider, step }))))(
    "nor is a $provider key where everyone may use the app, when it ends right before $step",
    async (at) => {
      vi.stubEnv("FES_ACCESS_MODE", "public");
      const t = setup();
      const seats = await team(t, ["ann", "bob"]);
      const meanwhile = () => removeSeat(t, "ann", seats.bob!);
      expect(await saveInterrupted(t, { who: "bob", ...at, meanwhile })).toBe("refused");
      expect(await owners(t)).toEqual([]);
      await keysOf(t, "bob", at.provider).save();
      expect(await owners(t)).toEqual(["bob"]);
    },
  );
});

describe("when an account is deleted", () => {
  test("its keys and everything counted about them go, and a teammate's stay", async () => {
    const t = setup();
    await team(t, ["ann", "bob"]);
    await saveAll(t, "ann");
    await saveAll(t, "bob");
    await keysOf(t, "ann", "openai").remove();
    await keysOf(t, "bob", "openai").remove();
    await deleteAccount(t, "bob");
    expect(await owners(t)).toEqual(["ann", "ann"]);
    expect(await about(t, "bob")).toEqual({ removals: [], quota: [] });
    expect(await about(t, "ann")).toMatchObject({ removals: [{ provider: "openai", count: 1 }], quota: [{ count: 3 }] });
  });

  test("they go when it has no seat, too", async () => {
    const t = setup();
    const seats = await team(t, ["ann", "bob"]);
    await saveAll(t, "bob");
    await t.run((ctx) => ctx.db.patch(seats.bob!, { status: "removed" }));
    await deleteAccount(t, "bob");
    expect(await owners(t)).toEqual([]);
  });

  test.each(MODEL_KEY_PROVIDERS)("a first %s key that was still being checked isn't saved", async (provider) => {
    const t = setup();
    await team(t, ["ann", "bob"]);
    expect(await saveDuring(t, "bob", provider, () => deleteAccount(t, "bob"))).toBe("refused");
    expect(await owners(t)).toEqual([]);
    expect(await about(t, "bob")).toEqual({ removals: [], quota: [] });
  });

  test.each(EVERY_STEP.flatMap((at) => ["invite_only", "public"].map((mode) => ({ ...at, mode }))))(
    "nothing about a $provider key is kept when that happens right before $step ($mode)",
    async ({ mode, ...at }) => {
      vi.stubEnv("FES_ACCESS_MODE", mode);
      const t = setup();
      await team(t, ["ann", "bob"]);
      expect(await saveInterrupted(t, { who: "bob", ...at, meanwhile: () => deleteAccount(t, "bob") })).toBe("refused");
      expect(await owners(t)).toEqual([]);
      expect(await about(t, "bob")).toEqual({ removals: [], quota: [] });
    },
  );
});

test("a key left behind by someone who left earlier isn't touched when a teammate leaves", async () => {
  const t = setup();
  const seats = await team(t, ["ann", "bob", "cat"]);
  await saveAll(t, "cat");
  await t.run((ctx) => ctx.db.patch(seats.cat!, { status: "removed" }));
  await removeSeat(t, "ann", seats.bob!);
  expect(await owners(t)).toEqual(["cat", "cat", "cat"]);
});
