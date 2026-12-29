/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { api, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { deliver, userDeleted, WEBHOOK_SECRET } from "../membership/clerkWebhook.fixtures";
import schema from "../schema";
import { actionCtx, agreed, consoleText, startStandIn, stubPlanEnv } from "./standIn.fixtures";
import { usableToken } from "./refresh";
import type { AiPlanProvider } from "./tables";

/* Connecting an AI plan, and everything that ends it. The provider is a
   stand-in (standIn.fixtures.ts). */

const modules = import.meta.glob("/convex/**/*.ts");
const setup = () => convexTest(schema, modules);
type T = ReturnType<typeof setup>;
const plans = api.aiPlans;

const as = (t: T, subject: string) =>
  t.withIdentity({ subject, issuer: "https://test.fes.ai", tokenIdentifier: `https://test.fes.ai|${subject}` });

const status = async (t: T, who: string, provider: AiPlanProvider = "chatgpt") =>
  (await as(t, who).query(plans.connections.list, {})).find((plan) => plan.provider === provider);

/** Lets time pass, and what was due then finish. The extra millisecond is for
 *  convex-test, which schedules a fraction of one late. */
async function wait(t: T, ms: number) {
  await vi.advanceTimersByTimeAsync(ms + 1);
  await t.finishInProgressScheduledFunctions();
}

async function connect(
  t: T,
  standIn: ReturnType<typeof startStandIn>,
  who: string,
  provider: AiPlanProvider = "chatgpt",
) {
  await as(t, who).action(plans.signIn.connect, agreed(provider));
  standIn.signIn = "approved";
  await wait(t, 5_000);
  standIn.signIn = "authorization_pending";
}

const rows = (t: T) =>
  t.run(async (ctx) => ({
    connections: await ctx.db.query("aiPlanConnections").collect(),
    signIns: await ctx.db.query("aiPlanSignIns").collect(),
    revocations: await ctx.db.query("aiPlanRevocations").collect(),
  }));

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

let written: () => string;
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubEnv("FES_ACCESS_MODE", "invite_only");
  vi.stubEnv("CLERK_WEBHOOK_SECRET", WEBHOOK_SECRET);
  stubPlanEnv();
  written = consoleText();
});
afterEach(() => {
  const logged = written();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  expect(logged).not.toContain("secret-");
});

describe("signing in", () => {
  test("shows the code, waits, and connects once the person has approved", async () => {
    const t = setup();
    const provider = startStandIn();
    await team(t, ["ann"]);
    expect(await status(t, "ann")).toEqual({ provider: "chatgpt", status: "not_connected" });

    await as(t, "ann").action(plans.signIn.connect, agreed("chatgpt"));
    expect(await status(t, "ann")).toMatchObject({ status: "waiting", userCode: "ABCD-1234", verificationUrl: expect.stringMatching(/^https:/) });
    await wait(t, 5_000);
    await wait(t, 5_000);
    expect(provider.polls).toBe(2);
    expect(await status(t, "ann")).toMatchObject({ status: "waiting" });

    provider.signIn = "approved";
    await wait(t, 5_000);
    expect(await status(t, "ann")).toMatchObject({ status: "connected", label: "Plus" });
    expect((await rows(t)).signIns).toEqual([]);

    await wait(t, 60_000);
    expect(provider.polls).toBe(3);
  });

  test("the browser and the database never hold a token anyone could read", async () => {
    const t = setup();
    const provider = startStandIn();
    await team(t, ["ann"]);
    await as(t, "ann").action(plans.signIn.connect, agreed("chatgpt"));
    const waiting = [await as(t, "ann").query(plans.connections.list, {}), await rows(t)];
    provider.signIn = "approved";
    await wait(t, 5_000);
    const connected = await as(t, "ann").query(plans.connections.list, {});
    for (const seen of [...waiting, connected, await rows(t)]) {
      expect(JSON.stringify(seen)).not.toContain("secret-");
    }
    expect(JSON.stringify(connected)).not.toMatch(/cipher/i);
  });

  test.each([
    ["denied", "access_denied"],
    ["expired", "expired_token"],
  ] as const)("%s: says so, stops asking, and can be tried again", async (reason, says) => {
    const t = setup();
    const provider = startStandIn();
    await team(t, ["ann"]);
    await as(t, "ann").action(plans.signIn.connect, agreed("chatgpt"));
    provider.signIn = says;
    await wait(t, 5_000);
    expect(await status(t, "ann")).toEqual({ provider: "chatgpt", status: "failed", reason });
    await wait(t, 60_000);
    expect(provider.polls).toBe(1);

    await connect(t, provider, "ann");
    expect(await status(t, "ann")).toMatchObject({ status: "connected" });
  });

  test("nobody approves: it ends when the code does, even if the provider is silent", async () => {
    const t = setup();
    const provider = startStandIn();
    await team(t, ["ann"]);
    await as(t, "ann").action(plans.signIn.connect, agreed("chatgpt"));
    provider.signIn = "down";
    for (let passed = 0; passed <= 900; passed += 5) await wait(t, 5_000);
    expect(await status(t, "ann")).toMatchObject({ status: "failed", reason: "expired" });
  });

  test("asks less often when the provider says to", async () => {
    const t = setup();
    const provider = startStandIn();
    await team(t, ["ann"]);
    await as(t, "ann").action(plans.signIn.connect, agreed("chatgpt"));
    provider.signIn = "slow_down";
    await wait(t, 5_000);
    provider.signIn = "authorization_pending";
    await wait(t, 5_000);
    expect(provider.polls).toBe(2);
    await wait(t, 5_000);
    expect(provider.polls).toBe(2);
    await wait(t, 5_000);
    expect(provider.polls).toBe(3);
  });

  test("Cancel ends it: nothing is asked again", async () => {
    const t = setup();
    const provider = startStandIn();
    await team(t, ["ann"]);
    await as(t, "ann").action(plans.signIn.connect, agreed("chatgpt"));
    await as(t, "ann").mutation(plans.signIn.cancel, { provider: "chatgpt" });
    provider.signIn = "approved";
    await wait(t, 60_000);
    expect(provider.polls).toBe(0);
    expect(await status(t, "ann")).toMatchObject({ status: "not_connected" });
  });

  test("approved just as it was cancelled: nothing is saved, and the tokens are revoked", async () => {
    const t = setup();
    const provider = startStandIn();
    await team(t, ["ann"]);
    await as(t, "ann").action(plans.signIn.connect, agreed("chatgpt"));
    provider.signIn = "approved";
    provider.beforeTokens = async () => {
      await as(t, "ann").mutation(plans.signIn.cancel, { provider: "chatgpt" });
    };
    provider.revoke = "down";
    await wait(t, 5_000);
    await wait(t, 1);
    expect(await rows(t)).toMatchObject({ connections: [], signIns: [], revocations: [{ attempts: 1 }] });

    provider.revoke = "works";
    await wait(t, 60_000);
    expect(provider.revoked).toEqual(["secret-refresh-1"]);
    expect((await rows(t)).revocations).toEqual([]);
  });

  test("signing in again starts a new row, which a late refresh of the last one can't touch", async () => {
    const t = setup();
    const provider = startStandIn();
    await team(t, ["ann"]);
    await connect(t, provider, "ann");
    const [old] = (await rows(t)).connections;
    if (old?.state.kind !== "connected") throw new Error("not connected");
    await t.run((ctx) => ctx.db.patch(old._id, { state: { kind: "needs_reconnect" } }));
    await connect(t, provider, "ann");
    const before = (await rows(t)).connections;
    expect(before).toHaveLength(1);

    const { kind: _, ...tokens } = old.state;
    await t.mutation(internal.aiPlans.refresh.save, {
      id: old._id, userId: "ann", provider: "chatgpt", refreshedFrom: tokens.accessTokenCipher, ...tokens,
    });
    expect((await rows(t)).connections).toEqual(before);
    await wait(t, 1);
    expect(provider.revoked).toEqual(["secret-refresh-1"]);
  });

  test("a second try takes the place of the first", async () => {
    const t = setup();
    const provider = startStandIn();
    await team(t, ["ann"]);
    await as(t, "ann").action(plans.signIn.connect, agreed("chatgpt"));
    await as(t, "ann").action(plans.signIn.connect, agreed("chatgpt"));
    expect((await rows(t)).signIns).toHaveLength(1);
    await wait(t, 5_000);
    expect(provider.polls).toBe(1);
  });

  test("cancelling one sign-in leaves the one that took its place", async () => {
    const t = setup();
    const provider = startStandIn();
    await team(t, ["ann", "bob"]);
    const start = (who: string) => as(t, who).action(plans.signIn.connect, agreed("chatgpt"));
    const cancel = (who: string, id: Id<"aiPlanSignIns"> | null) =>
      as(t, who).mutation(plans.signIn.cancel, { provider: "chatgpt", id: id! });
    const first = await start("ann");
    await wait(t, 1_000);
    const second = await start("ann");
    expect(second).not.toBe(first);

    await cancel("ann", first);
    await cancel("bob", second);
    expect((await rows(t)).signIns.map((row) => row._id)).toEqual([second]);
    provider.signIn = "approved";
    await wait(t, 5_000);
    expect(await status(t, "ann")).toMatchObject({ status: "connected" });

    const bobs = await start("bob");
    await cancel("bob", bobs);
    expect((await rows(t)).signIns).toEqual([]);
  });

  test("one that was slow to start doesn't take the place of a later one", async () => {
    const t = setup();
    startStandIn();
    await team(t, ["ann"]);
    const begin = (startedAt: number, userCode: string) =>
      t.mutation(internal.aiPlans.signIn.begin, {
        userId: "ann", ...agreed("chatgpt"), startedAt, userCode, deviceCodeCipher: "x",
        verificationUrl: "https://example.test", intervalMs: 5_000, expiresAt: Date.now() + 60_000,
      });
    const slowStart = Date.now();
    await vi.advanceTimersByTimeAsync(2_000);
    const later = await begin(Date.now() - 1, "LATER");
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await begin(slowStart, "SLOW")).toBeNull();
    expect(await status(t, "ann")).toMatchObject({ status: "waiting", userCode: "LATER" });

    await t.mutation(internal.aiPlans.signIn.fail, { id: later!, reason: "denied" });
    expect(await begin(slowStart, "SLOW")).not.toBeNull();
  });

  test("a connected plan isn't replaced", async () => {
    const t = setup();
    const provider = startStandIn();
    await team(t, ["ann"]);
    await connect(t, provider, "ann");
    await expect(as(t, "ann").action(plans.signIn.connect, agreed("chatgpt"))).rejects.toThrow("already connected");
  });

  test("the 13th try in a minute is refused without asking the provider", async () => {
    const t = setup();
    startStandIn();
    await team(t, ["ann"]);
    for (let i = 0; i < 12; i += 1) await as(t, "ann").action(plans.signIn.connect, agreed("chatgpt"));
    const before = vi.mocked(fetch).mock.calls.length;
    await expect(as(t, "ann").action(plans.signIn.connect, agreed("chatgpt"))).rejects.toThrow("Too many tries");
    expect(vi.mocked(fetch).mock.calls).toHaveLength(before);
  });
});

describe("switched off", () => {
  test("nothing is listed, and a sign-in is refused without asking the provider", async () => {
    const t = setup();
    startStandIn();
    await team(t, ["ann"]);
    for (const [name, value] of [["FES_AI_PLANS", ""], ["FES_AI_PLANS_STAND_IN", "https://example.com"], ["AI_PLAN_ENCRYPTION_KEY", ""]]) {
      stubPlanEnv();
      vi.stubEnv(name, value);
      expect(await as(t, "ann").query(plans.connections.list, {})).toEqual([]);
      await expect(as(t, "ann").action(plans.signIn.connect, agreed("chatgpt"))).rejects.toThrow("turned off for now");
    }
    expect(fetch).not.toHaveBeenCalled();
  });

  test("only the providers that are named are on", async () => {
    const t = setup();
    startStandIn();
    await team(t, ["ann"]);
    vi.stubEnv("FES_AI_PLANS", " Grok ,, nobody");
    expect((await as(t, "ann").query(plans.connections.list, {})).map((plan) => plan.provider)).toEqual(["grok"]);
    await expect(as(t, "ann").action(plans.signIn.connect, agreed("chatgpt"))).rejects.toThrow("turned off for now");
  });

  test("while there are testers, only they can see, connect or use a plan", async () => {
    const t = setup();
    const provider = startStandIn();
    await team(t, ["ann", "bob"]);
    await connect(t, provider, "ann");
    await connect(t, provider, "bob");
    vi.stubEnv("FES_AI_PLANS_TESTERS", "someone, bob");
    expect(await status(t, "bob")).toMatchObject({ status: "connected" });
    expect(await usableToken(actionCtx(t), { userId: "bob", provider: "chatgpt" })).toMatchObject({ token: "secret-access-2" });

    expect(await as(t, "ann").query(plans.connections.list, {})).toEqual([]);
    await expect(usableToken(actionCtx(t), { userId: "ann", provider: "chatgpt" })).rejects.toMatchObject({ problem: "off" });
    await expect(as(t, "ann").action(plans.signIn.connect, agreed("grok"))).rejects.toThrow("turned off for now");
    vi.stubEnv("FES_AI_PLANS_TESTERS", " , ");
    expect(await as(t, "bob").query(plans.connections.list, {})).toEqual([]);

    await as(t, "ann").mutation(plans.connections.disconnect, { provider: "chatgpt" });
    expect((await rows(t)).connections.map((row) => row.userId)).toEqual(["bob"]);
  });

  test("a stand-in address that exists outside this machine doesn't count", async () => {
    const t = setup();
    startStandIn();
    await team(t, ["ann"]);
    for (const address of ["https://example.com", "https://plans.invalid.example.com", "not an address"]) {
      vi.stubEnv("FES_AI_PLANS_STAND_IN", address);
      expect(await as(t, "ann").query(plans.connections.list, {})).toEqual([]);
    }
  });

  test("a sign-in in progress stops, and a connected plan can still be disconnected", async () => {
    const t = setup();
    const provider = startStandIn();
    await team(t, ["ann"]);
    await connect(t, provider, "ann");
    await as(t, "ann").action(plans.signIn.connect, agreed("grok"));
    const polls = provider.polls;
    vi.stubEnv("FES_AI_PLANS", "");
    provider.signIn = "approved";
    await wait(t, 60_000);
    expect(provider.polls).toBe(polls);

    await as(t, "ann").mutation(plans.connections.disconnect, { provider: "chatgpt" });
    await wait(t, 1);
    expect((await rows(t)).connections).toEqual([]);
    expect(provider.revoked).toHaveLength(1);
  });
});

describe("someone else's plan", () => {
  test("a teammate can't see, use, cancel or remove it", async () => {
    const t = setup();
    const provider = startStandIn();
    await team(t, ["ann", "bob"]);
    await connect(t, provider, "ann");
    await as(t, "ann").action(plans.signIn.connect, agreed("grok"));

    expect(await as(t, "bob").query(plans.connections.list, {})).toEqual(
      ["chatgpt", "grok", "claude"].map((name) => ({ provider: name, status: "not_connected" })),
    );
    await expect(usableToken(actionCtx(t), { userId: "bob", provider: "chatgpt" })).rejects.toMatchObject({ problem: "not_connected" });
    await as(t, "bob").mutation(plans.connections.disconnect, { provider: "chatgpt" });
    await as(t, "bob").mutation(plans.signIn.cancel, { provider: "grok" });
    expect(await status(t, "ann")).toMatchObject({ status: "connected" });
    expect(await status(t, "ann", "grok")).toMatchObject({ status: "waiting" });
  });

  test("a row copied to someone else, or to another provider, doesn't open", async () => {
    const t = setup();
    const provider = startStandIn();
    await team(t, ["ann", "bob"]);
    await connect(t, provider, "ann");
    const copies = [{ userId: "bob", provider: "chatgpt" as const }, { userId: "ann", provider: "grok" as const }];
    await t.run(async (ctx) => {
      const { _id, _creationTime, ...row } = (await ctx.db.query("aiPlanConnections").first())!;
      for (const owner of copies) await ctx.db.insert("aiPlanConnections", { ...row, ...owner });
    });
    for (const owner of copies) {
      await expect(usableToken(actionCtx(t), owner)).rejects.toMatchObject({ problem: "needs_reconnect" });
    }
    expect(await usableToken(actionCtx(t), { userId: "ann", provider: "chatgpt" })).toMatchObject({ token: "secret-access-1" });
  });

  test("someone without a seat, or signed out, gets nothing", async () => {
    const t = setup();
    startStandIn();
    await team(t, ["ann"]);
    for (const caller of [as(t, "stranger"), t]) {
      await expect(caller.query(plans.connections.list, {})).rejects.toThrow();
      await expect(caller.action(plans.signIn.connect, agreed("chatgpt"))).rejects.toThrow();
      await expect(caller.mutation(plans.connections.disconnect, { provider: "chatgpt" })).rejects.toThrow();
      await expect(caller.mutation(plans.signIn.cancel, { provider: "chatgpt" })).rejects.toThrow();
    }
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe("ending it", () => {
  test("Disconnect deletes the row and revokes the sign-in", async () => {
    const t = setup();
    const provider = startStandIn();
    await team(t, ["ann"]);
    await connect(t, provider, "ann");
    await as(t, "ann").mutation(plans.connections.disconnect, { provider: "chatgpt" });
    expect(await status(t, "ann")).toMatchObject({ status: "not_connected" });
    await wait(t, 1);
    expect(provider.revoked).toEqual(["secret-refresh-1"]);
    expect(await rows(t)).toEqual({ connections: [], signIns: [], revocations: [] });
  });

  test("an outage: the revoke is tried again, and in the end our copy goes anyway", async () => {
    const t = setup();
    const provider = startStandIn();
    await team(t, ["ann"]);
    await connect(t, provider, "ann");
    provider.revoke = "down";
    await as(t, "ann").mutation(plans.connections.disconnect, { provider: "chatgpt" });
    await wait(t, 1);
    await wait(t, 60_000);
    expect((await rows(t)).revocations).toHaveLength(1);
    await wait(t, 10 * 60_000);
    await wait(t, 60 * 60_000);
    expect((await rows(t)).revocations).toEqual([]);
  });

  test("a revoke that died is picked up by the sweep", async () => {
    const t = setup();
    const provider = startStandIn();
    await team(t, ["ann"]);
    await connect(t, provider, "ann");
    await t.run(async (ctx) => {
      const { _id, state } = (await ctx.db.query("aiPlanConnections").first())!;
      if (state.kind !== "connected") throw new Error("not connected");
      await ctx.db.delete(_id);
      await ctx.db.insert("aiPlanRevocations", {
        userId: "ann", provider: "chatgpt", secret: "refresh", tokenCipher: state.refreshTokenCipher!, attempts: 0, nextAttemptAt: Date.now() - 10 * 60_000,
      });
    });
    await t.mutation(internal.aiPlans.sweep.run, {});
    await wait(t, 1);
    expect(provider.revoked).toEqual(["secret-refresh-1"]);
  });

  test("the sweep clears expired sign-ins and leaves the others", async () => {
    const t = setup();
    startStandIn();
    await team(t, ["ann"]);
    await as(t, "ann").action(plans.signIn.connect, agreed("chatgpt"));
    await t.mutation(internal.aiPlans.sweep.run, {});
    expect((await rows(t)).signIns).toHaveLength(1);
    vi.setSystemTime(Date.now() + 20 * 60_000);
    await t.mutation(internal.aiPlans.sweep.run, {});
    expect((await rows(t)).signIns).toEqual([]);
  });

  test("a removed member's plans and sign-ins go, and a teammate's stay", async () => {
    const t = setup();
    const provider = startStandIn();
    const seats = await team(t, ["ann", "bob"]);
    await connect(t, provider, "ann");
    await connect(t, provider, "bob");
    await connect(t, provider, "bob", "claude");
    await as(t, "bob").action(plans.signIn.connect, agreed("grok"));
    await as(t, "ann").mutation(api.membership.members.remove, { membershipId: seats.bob! });
    await wait(t, 1);
    const left = await rows(t);
    expect(left.connections.map((row) => row.userId)).toEqual(["ann"]);
    expect(left.signIns).toEqual([]);
    expect(provider.revoked.sort()).toEqual(["secret-refresh-2", "secret-refresh-3"]);
  });

  test("a deleted account's plans go, even when it has no seat", async () => {
    const t = setup();
    const provider = startStandIn();
    const seats = await team(t, ["ann", "bob"]);
    await connect(t, provider, "bob");
    await t.run((ctx) => ctx.db.patch(seats.bob!, { status: "removed" }));
    expect((await deliver(t, userDeleted("bob", Date.now()), { id: "msg_1" })).status).toBe(200);
    await wait(t, 1);
    expect((await rows(t)).connections).toEqual([]);
    expect(provider.revoked).toEqual(["secret-refresh-1"]);
  });

  test("a seat that ends during a sign-in: approving it connects nothing", async () => {
    const t = setup();
    const provider = startStandIn();
    const seats = await team(t, ["ann", "bob"]);
    await as(t, "bob").action(plans.signIn.connect, agreed("chatgpt"));
    await as(t, "ann").mutation(api.membership.members.remove, { membershipId: seats.bob! });
    provider.signIn = "approved";
    await wait(t, 60_000);
    expect((await rows(t)).connections).toEqual([]);
  });
});
