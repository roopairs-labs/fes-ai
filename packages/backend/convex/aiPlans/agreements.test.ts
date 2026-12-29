/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { api, internal } from "../_generated/api";
import { deliver, userDeleted, WEBHOOK_SECRET } from "../membership/clerkWebhook.fixtures";
import schema from "../schema";
import { planNotice } from "./notice";
import { agreed, startStandIn, stubPlanEnv } from "./standIn.fixtures";

/* No connection without a saved agreement to the notice as it reads today. */

const modules = import.meta.glob("/convex/**/*.ts");
const setup = () => convexTest(schema, modules);
type T = ReturnType<typeof setup>;
const { connect } = api.aiPlans.signIn;

const as = (t: T, subject: string) =>
  t.withIdentity({ subject, issuer: "https://test.fes.ai", tokenIdentifier: `https://test.fes.ai|${subject}` });

const rows = (t: T) =>
  t.run(async (ctx) => ({
    agreements: await ctx.db.query("aiPlanAgreements").collect(),
    signIns: await ctx.db.query("aiPlanSignIns").collect(),
    connections: await ctx.db.query("aiPlanConnections").collect(),
  }));

async function wait(t: T, ms: number) {
  await vi.advanceTimersByTimeAsync(ms + 1);
  await t.finishInProgressScheduledFunctions();
}

async function approve(t: T, standIn: ReturnType<typeof startStandIn>) {
  standIn.signIn = "approved";
  await wait(t, 5_000);
  standIn.signIn = "authorization_pending";
}

async function seat(t: T, userId: string) {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const workspaceId = await ctx.db.insert("workspaces", { name: "Acme", ownerUserId: "boss", createdAt: now, kind: "company" });
    const member = { workspaceId, status: "active" as const, createdAt: now, updatedAt: now };
    await ctx.db.insert("memberships", { ...member, userId: "boss", email: "boss@acme.test", role: "owner" });
    return await ctx.db.insert("memberships", { ...member, userId, email: `${userId}@acme.test`, role: "member" });
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubEnv("FES_ACCESS_MODE", "invite_only");
  vi.stubEnv("CLERK_WEBHOOK_SECRET", WEBHOOK_SECRET);
  stubPlanEnv();
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("the agreement", () => {
  test("is saved with what was read and when, as the sign-in starts", async () => {
    const t = setup();
    startStandIn();
    await seat(t, "ann");
    vi.setSystemTime(new Date("2027-01-05T12:00:00Z"));

    await as(t, "ann").action(connect, agreed("chatgpt"));

    const { agreements, signIns } = await rows(t);
    expect(signIns).toHaveLength(1);
    expect(agreements).toMatchObject([
      { userId: "ann", provider: "chatgpt", wording: planNotice("chatgpt").version, agreedAt: Date.parse("2027-01-05T12:00:00Z") },
    ]);
  });

  test.each([
    ["an old", "2026-12-01"],
    ["a made-up", "yes"],
    ["an empty", ""],
  ])("%s wording is refused, and the provider is never asked", async (_, wording) => {
    const t = setup();
    startStandIn();
    await seat(t, "ann");

    await expect(as(t, "ann").action(connect, { provider: "chatgpt", wording })).rejects.toThrow("notice about connecting has changed");
    expect(await rows(t)).toEqual({ agreements: [], signIns: [], connections: [] });
    expect(fetch).not.toHaveBeenCalled();
  });

  test("a call that leaves the wording out is refused", async () => {
    const t = setup();
    startStandIn();
    await seat(t, "ann");

    await expect(as(t, "ann").action(connect, { provider: "chatgpt" } as ReturnType<typeof agreed>)).rejects.toThrow("wording");
    expect((await rows(t)).signIns).toEqual([]);
  });

  test("the step that starts waiting checks the wording itself", async () => {
    const t = setup();
    await seat(t, "ann");
    const start = {
      userId: "ann", provider: "chatgpt" as const, wording: "2026-12-01", startedAt: Date.now(), deviceCodeCipher: "x",
      userCode: "ABCD", verificationUrl: "https://example.test", intervalMs: 5_000, expiresAt: Date.now() + 60_000,
    };
    await expect(t.mutation(internal.aiPlans.signIn.begin, start)).rejects.toThrow("notice about connecting has changed");
    expect(await rows(t)).toEqual({ agreements: [], signIns: [], connections: [] });
  });

  test("an approved sign-in without a current agreement connects nothing, and its tokens are revoked", async () => {
    const t = setup();
    const standIn = startStandIn();
    await seat(t, "ann");
    await as(t, "ann").action(connect, agreed("chatgpt"));
    /* As if the notice had changed since. */
    await t.run(async (ctx) => {
      const agreement = (await ctx.db.query("aiPlanAgreements").first())!;
      await ctx.db.patch(agreement._id, { wording: "2026-12-01" });
    });

    standIn.revoke = "down";
    await approve(t, standIn);
    await wait(t, 1);

    expect(await rows(t)).toMatchObject({ signIns: [], connections: [] });
    const queued = () => t.run((ctx) => ctx.db.query("aiPlanRevocations").collect());
    expect(await queued()).toMatchObject([{ userId: "ann", provider: "chatgpt", attempts: 1 }]);

    standIn.revoke = "works";
    await wait(t, 60_000);
    expect(standIn.revoked).toEqual(["secret-refresh-1"]);
    expect(await queued()).toEqual([]);
  });

  test("is for one person and one provider", async () => {
    const t = setup();
    const standIn = startStandIn();
    await seat(t, "ann");
    await as(t, "ann").action(connect, agreed("chatgpt"));
    await approve(t, standIn);
    await as(t, "ann").action(connect, agreed("grok"));
    await approve(t, standIn);

    const { agreements } = await rows(t);
    expect(agreements.map((row) => [row.userId, row.provider])).toEqual([["ann", "chatgpt"], ["ann", "grok"]]);
  });

  test("keeps the first time each wording was agreed to", async () => {
    const t = setup();
    startStandIn();
    await seat(t, "ann");
    await as(t, "ann").action(connect, agreed("chatgpt"));
    const [first] = (await rows(t)).agreements;
    await wait(t, 60_000);
    await as(t, "ann").action(connect, agreed("chatgpt"));

    expect((await rows(t)).agreements).toEqual([first]);
  });

  test("stays after a disconnect and after the seat ends, and goes with the account", async () => {
    const t = setup();
    const standIn = startStandIn();
    const membershipId = await seat(t, "ann");
    await as(t, "ann").action(connect, agreed("chatgpt"));
    await approve(t, standIn);

    await as(t, "ann").mutation(api.aiPlans.connections.disconnect, { provider: "chatgpt" });
    expect((await rows(t)).agreements).toHaveLength(1);

    await as(t, "boss").mutation(api.membership.members.remove, { membershipId });
    expect((await rows(t)).agreements).toHaveLength(1);

    expect((await deliver(t, userDeleted("ann", Date.now()), { id: "msg_1" })).status).toBe(200);
    expect((await rows(t)).agreements).toEqual([]);
  });
});
