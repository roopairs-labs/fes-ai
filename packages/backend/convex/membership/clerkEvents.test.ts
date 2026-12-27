/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import schema from "../schema";
import { deliver, svixSignature, userDeleted, userEvent, WEBHOOK_SECRET } from "./clerkWebhook.fixtures";

/* Clerk delivers at least once, in any order, and lets an operator replay a
   message for 30 days
   (https://clerk.com/docs/guides/development/webhooks/overview). Each
   delivery has to land exactly once, whatever happens around it. */

const modules = import.meta.glob("/convex/**/*.ts");
const setup = () => convexTest(schema, modules);
type T = ReturnType<typeof setup>;

let outbound: Array<{ url: string; body: Record<string, unknown> }> = [];
let resendAnswers: number[] = [];

const mirrorRow = (t: T, subject: string) =>
  t.run(async (ctx) =>
    ctx.db.query("clerkUsers").withIndex("by_subject", (q) => q.eq("subject", subject)).unique(),
  );
const recordedIds = (t: T) =>
  t.run(async (ctx) => (await ctx.db.query("clerkWebhookEvents").collect()).map((row) => row.svixId));
const settle = (t: T) => t.finishAllScheduledFunctions(vi.runAllTimers);

const signupsCounted = () => outbound.filter((call) => call.body.event === "signup_completed");
const resendCalls = () => outbound.filter((call) => call.url.startsWith("https://api.resend.com/"));

beforeEach(() => {
  outbound = [];
  resendAnswers = [];
  vi.useFakeTimers();
  vi.stubEnv("CLERK_WEBHOOK_SECRET", WEBHOOK_SECRET);
  vi.stubEnv("FES_ACCESS_MODE", "public");
  vi.stubEnv("POSTHOG_PROJECT_TOKEN", "test-project");
  vi.stubEnv("RESEND_API_KEY", "test-resend");
  vi.stubEnv("RESEND_AUDIENCE_ID", "test-audience");
  vi.stubGlobal("fetch", async (url: unknown, init?: RequestInit) => {
    outbound.push({ url: String(url), body: JSON.parse(String(init?.body ?? "{}")) });
    const resend = String(url).startsWith("https://api.resend.com/");
    return new Response("{}", { status: (resend ? resendAnswers.shift() : undefined) ?? 200 });
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("a sign-up counts once", () => {
  const created = userEvent("user.created", { id: "user_1", email: "Pat@Acme.test", updatedAt: 1000 });

  test("however many copies of the message arrive, together or later", async () => {
    const t = setup();
    const together = await Promise.all(
      Array.from({ length: 5 }, () => deliver(t, created, { id: "msg_1" })),
    );
    const later = await deliver(t, created, { id: "msg_1" });
    await settle(t);

    expect([...together, later].map((res) => res.status)).toEqual([200, 200, 200, 200, 200, 200]);
    expect(await recordedIds(t)).toEqual(["msg_1"]);
    expect(await mirrorRow(t, "user_1")).toMatchObject({ primaryEmail: "pat@acme.test", primaryEmailVerified: true });
    expect(signupsCounted()).toHaveLength(1);
    expect(resendCalls()).toHaveLength(1);
    expect(resendCalls()[0]!.body).toMatchObject({ email: "pat@acme.test", first_name: "Pat", last_name: "Lee" });
  }, 30_000);

  test("when Resend is down: Clerk still gets a 200, and only the Resend call is retried", async () => {
    const t = setup();
    resendAnswers = [500, 429];
    const res = await deliver(t, created, { id: "msg_1" });
    expect(res.status).toBe(200);
    await settle(t);

    expect(resendCalls()).toHaveLength(3);
    expect(signupsCounted()).toHaveLength(1);
  });

  test("a call Resend refuses outright isn't repeated, and a long outage ends", async () => {
    const t = setup();
    resendAnswers = [422];
    await deliver(t, created, { id: "msg_1" });
    await settle(t);
    expect(resendCalls()).toHaveLength(1);

    outbound = [];
    resendAnswers = Array.from({ length: 50 }, () => 503);
    await deliver(t, userEvent("user.created", { id: "user_2", email: "b@acme.test", updatedAt: 1000 }), {
      id: "msg_2",
    });
    await settle(t);
    expect(resendCalls().length).toBeGreaterThan(1);
    expect(resendCalls().length).toBeLessThan(10);
  });

  test("when Resend isn't set up", async () => {
    vi.stubEnv("RESEND_API_KEY", "");
    const t = setup();
    const res = await deliver(t, created, { id: "msg_1" });
    await settle(t);

    expect(res.status).toBe(200);
    expect(signupsCounted()).toHaveLength(1);
    expect(resendCalls()).toHaveLength(0);
  });

  test("when user.updated arrives first, and the newer address stays", async () => {
    const t = setup();
    await deliver(t, userEvent("user.updated", { id: "user_1", email: "new@acme.test", updatedAt: 2000 }), {
      id: "msg_2",
    });
    await deliver(t, created, { id: "msg_1" });
    await settle(t);

    expect(await mirrorRow(t, "user_1")).toMatchObject({ primaryEmail: "new@acme.test", eventAt: 2000 });
    expect(signupsCounted()).toHaveLength(1);
  });

  test("and neither an unverified address nor a deleted account reaches Resend", async () => {
    const t = setup();
    await deliver(
      t,
      userEvent("user.created", { id: "user_1", email: "typo@acme.test", updatedAt: 1000, verified: false }),
      { id: "msg_1" },
    );
    await deliver(t, userDeleted("user_2", 2000), { id: "msg_2" });
    await deliver(t, userEvent("user.created", { id: "user_2", email: "gone@acme.test", updatedAt: 1000 }), {
      id: "msg_3",
    });
    await settle(t);
    expect(resendCalls()).toHaveLength(0);
  });

  test("and not at all while the product is invite only", async () => {
    vi.stubEnv("FES_ACCESS_MODE", "invite_only");
    const t = setup();
    await deliver(t, created, { id: "msg_1" });
    await settle(t);
    expect(outbound).toEqual([]);
    expect(await mirrorRow(t, "user_1")).toMatchObject({ primaryEmail: "pat@acme.test" });
  });
});

describe("what gets recorded as handled", () => {
  beforeEach(() => vi.stubEnv("FES_ACCESS_MODE", "invite_only"));

  test("an event type without a handler is acknowledged but not recorded, so it can be replayed once there is one", async () => {
    const t = setup();
    const res = await deliver(
      t,
      { object: "event", type: "organizationMembership.created", timestamp: 1000, data: { id: "orgmem_1" } },
      { id: "msg_1" },
    );
    expect(res.status).toBe(200);
    expect(await recordedIds(t)).toEqual([]);
  });

  const known = userEvent("user.updated", { id: "user_1", email: "pat@acme.test", updatedAt: 1000 });
  const later = userEvent("user.updated", { id: "user_1", email: "pat@acme.test", updatedAt: 2000 });
  test.each<[string, unknown]>([
    ["a body that isn't JSON", "{"],
    ["null", null],
    ["a list", []],
    ["no type", { timestamp: 2000, data: later.data }],
    ["no data", { type: "user.updated", timestamp: 2000 }],
    ["a user without an id", { ...later, data: { ...later.data, id: undefined } }],
    ["a user without an address list", { ...later, data: { ...later.data, email_addresses: undefined } }],
    ["an address without its text", { ...later, data: { ...later.data, email_addresses: [{ id: "idn_primary" }] } }],
    ["a user with nothing to order it by", { ...later, timestamp: undefined, data: { ...later.data, updated_at: undefined } }],
    ["a deletion without an id", { type: "user.deleted", timestamp: 2000, data: { deleted: true } }],
  ])("refuses %s, so Clerk shows the failure and nothing changes", async (_label, event) => {
    const t = setup();
    await deliver(t, known, { id: "msg_known" });
    const before = await mirrorRow(t, "user_1");
    const res = await deliver(t, event, { id: "msg_bad" });

    expect(res.status).toBe(400);
    expect(await recordedIds(t)).toEqual(["msg_known"]);
    expect(await mirrorRow(t, "user_1")).toEqual(before);
  });
});

describe("the signature", () => {
  beforeEach(() => vi.stubEnv("FES_ACCESS_MODE", "invite_only"));
  const event = userEvent("user.updated", { id: "user_1", email: "pat@acme.test", updatedAt: 1000 });

  test("is found among several, as sent while a secret is being rotated", async () => {
    const t = setup();
    const other = await svixSignature({ id: "msg_1", timestamp: 1, body: "" });
    const res = await deliver(t, event, { id: "msg_1", signatures: (valid) => `v1a,${other} v1,${other} v1,${valid}` });
    expect(res.status).toBe(200);
  });

  test.each<[string, (valid: string) => string]>([
    ["another version", (valid) => `v2,${valid}`],
    ["no version", (valid) => valid],
    ["a cut-off signature", (valid) => `v1,${valid.slice(0, -4)}`],
    ["an empty signature", () => "v1,"],
    ["an empty header", () => ""],
  ])("is refused with %s", async (_label, signatures) => {
    const t = setup();
    const res = await deliver(t, event, { id: "msg_1", signatures });
    expect(res.status).toBe(401);
    expect(await mirrorRow(t, "user_1")).toBeNull();
  });

  test.each([undefined, "", "whsec_", "whsec_not base64!"])(
    "can't be checked with the secret %j, and the route says so",
    async (secret) => {
      vi.stubEnv("CLERK_WEBHOOK_SECRET", secret);
      const t = setup();
      const res = await deliver(t, event, { id: "msg_1" });
      expect(res.status).toBe(500);
      expect(await res.text()).toBe("Webhook not configured");
      expect(await mirrorRow(t, "user_1")).toBeNull();
    },
  );
});

describe("order and repetition don't matter", () => {
  /* Clerk doesn't bump updated_at on every change, and says to break a tie with
     the event's own timestamp. */
  test("of two changes with the same updated_at, the later event wins whichever lands first", async () => {
    vi.stubEnv("FES_ACCESS_MODE", "invite_only");
    const change = (email: string, sentAt: number) =>
      userEvent("user.updated", { id: "user_1", email, updatedAt: 1000, sentAt });
    const earlier = { event: change("old@acme.test", 1001), id: "msg_1" };
    const later = { event: change("new@acme.test", 1002), id: "msg_2" };

    for (const order of [[earlier, later], [later, earlier]]) {
      const t = setup();
      for (const { event, id } of order) expect((await deliver(t, event, { id })).status).toBe(200);
      expect((await mirrorRow(t, "user_1"))?.primaryEmail).toBe("new@acme.test");
    }
  });

  /** Deterministic shuffle, so a failure can be replayed from its seed. */
  function shuffled<Item>(items: Item[], seed: number): Item[] {
    let state = seed + 1;
    const next = () => (state = (state * 48271) % 2147483647) / 2147483647;
    return items
      .map((item) => ({ item, key: next() }))
      .sort((a, b) => a.key - b.key)
      .map(({ item }) => item);
  }

  test.each([
    ["an account that is still there", false],
    ["an account that was deleted", true],
  ])("%s ends up the same after any mix of late and repeated deliveries", async (_label, deleted) => {
    vi.stubEnv("FES_ACCESS_MODE", "invite_only");
    const history = [
      userEvent("user.created", { id: "user_1", email: "first@acme.test", updatedAt: 1000, verified: false }),
      userEvent("user.updated", { id: "user_1", email: "first@acme.test", updatedAt: 2000 }),
      userEvent("user.updated", { id: "user_1", email: "second@acme.test", updatedAt: 3000, lastName: "Lee-Ray" }),
      userEvent("user.updated", { id: "user_1", email: "third@acme.test", updatedAt: 4000 }),
      userEvent("user.updated", { id: "user_1", email: "third@acme.test", updatedAt: 4000, sentAt: 4001, firstName: null }),
      ...(deleted ? [userDeleted("user_1", 5000)] : []),
    ].map((event, index) => ({ event, id: `msg_${index}` }));

    for (let seed = 0; seed < 25; seed++) {
      const t = setup();
      for (const { event, id } of shuffled([...history, ...history], seed)) {
        expect((await deliver(t, event, { id })).status).toBe(200);
      }
      const row = await mirrorRow(t, "user_1");
      expect({ seed, deleted: row?.deleted, verified: row?.primaryEmailVerified }).toEqual({
        seed,
        deleted,
        verified: !deleted,
      });
      if (!deleted) expect({ seed, email: row?.primaryEmail, name: row?.name }).toEqual({ seed, email: "third@acme.test", name: "Lee" });
    }
  }, 60_000);
});
