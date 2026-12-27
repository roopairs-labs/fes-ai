/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { internal } from "../_generated/api";
import schema from "../schema";
import {
  deliver,
  signedRequest,
  svixSignature,
  userDeleted,
  userEvent,
  WEBHOOK_PATH,
  WEBHOOK_SECRET,
} from "./clerkWebhook.fixtures";

/* Clerk delivers at least once, in any order, and lets an operator replay a
   message for 30 days
   (https://clerk.com/docs/guides/development/webhooks/overview). Each
   delivery has to land exactly once, whatever happens around it. */

// Lets a test make the next write to the mirror fail.
const mirror = vi.hoisted(() => ({ failNext: false }));
vi.mock(import("./emailVerification"), async (importOriginal) => {
  const real = await importOriginal();
  return {
    ...real,
    mirrorClerkUser: async (...args: Parameters<typeof real.mirrorClerkUser>) => {
      if (mirror.failNext) {
        mirror.failNext = false;
        throw new Error("the write failed");
      }
      return await real.mirrorClerkUser(...args);
    },
  };
});

const modules = import.meta.glob("/convex/**/*.ts");
const setup = () => convexTest(schema, modules);
type T = ReturnType<typeof setup>;

/** An HTTP status, or a server that never answers. */
type Answer = number | "none";
let outbound: Array<{ url: string; body: Record<string, unknown> }> = [];
let resendAnswers: Answer[] = [];
let posthogAnswer: Answer = 200;

const mirrorRow = (t: T, subject: string) =>
  t.run(async (ctx) =>
    ctx.db.query("clerkUsers").withIndex("by_subject", (q) => q.eq("subject", subject)).unique(),
  );
const recordedIds = (t: T) =>
  t.run(async (ctx) => (await ctx.db.query("clerkWebhookEvents").collect()).map((row) => row.svixId));
const settle = (t: T) => t.finishAllScheduledFunctions(vi.runAllTimers);

const signupsCounted = () => outbound.filter((call) => call.body.event === "signup_completed");
const resendCalls = () => outbound.filter((call) => call.url.startsWith("https://api.resend.com/"));
const resendReports = () =>
  outbound.filter((call) => call.body.event === "resend_contact_synced").map((call) => call.body.properties);

/** Sends copies of one message, all of them past the signature check before
 *  any goes on. Under Promise.all alone, convex-test never overlaps them. */
async function deliverTogether(t: T, event: unknown, id: string, copies: number): Promise<Response[]> {
  const request = await signedRequest(event, { id });
  const sign = crypto.subtle.sign.bind(crypto.subtle);
  let checked = 0;
  let release = () => {};
  const allChecked = new Promise<void>((resolve) => (release = resolve));
  vi.spyOn(crypto.subtle, "sign").mockImplementation(async (...args: Parameters<typeof sign>) => {
    const mac = await sign(...args);
    if (++checked === copies) release();
    await allChecked;
    return mac;
  });
  try {
    return await Promise.all(Array.from({ length: copies }, () => t.fetch(WEBHOOK_PATH, request)));
  } finally {
    vi.restoreAllMocks();
  }
}

beforeEach(() => {
  outbound = [];
  resendAnswers = [];
  posthogAnswer = 200;
  mirror.failNext = false;
  vi.useFakeTimers();
  vi.stubEnv("CLERK_WEBHOOK_SECRET", WEBHOOK_SECRET);
  vi.stubEnv("FES_ACCESS_MODE", "public");
  vi.stubEnv("POSTHOG_PROJECT_TOKEN", "test-project");
  vi.stubEnv("RESEND_API_KEY", "test-resend");
  vi.stubEnv("RESEND_AUDIENCE_ID", "test-audience");
  vi.stubGlobal("fetch", async (url: unknown, init?: RequestInit) => {
    outbound.push({ url: String(url), body: JSON.parse(String(init?.body ?? "{}")) });
    const resend = String(url).startsWith("https://api.resend.com/");
    const answer = resend ? (resendAnswers.shift() ?? 200) : posthogAnswer;
    if (answer !== "none") return new Response("{}", { status: answer });
    // Without a timeout of its own, the caller waits forever.
    if (!init?.signal) return await new Promise<Response>(() => {});
    throw new DOMException("The operation timed out.", "TimeoutError");
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("a sign-up counts once", () => {
  const created = userEvent("user.created", { id: "user_1", email: "Pat@Acme.test", updatedAt: 1000 });

  test("however many copies of the message arrive, together or later", async () => {
    const t = setup();
    const together = await deliverTogether(t, created, "msg_1", 5);
    const later = await deliver(t, created, { id: "msg_1" });
    await settle(t);

    const answers = await Promise.all([...together, later].map((res) => res.text()));
    expect(answers.sort()).toEqual(["applied", ...Array.from({ length: 5 }, () => "duplicate")]);
    expect(await recordedIds(t)).toEqual(["msg_1"]);
    expect(await mirrorRow(t, "user_1")).toMatchObject({ primaryEmail: "pat@acme.test", primaryEmailVerified: true });
    expect(signupsCounted()).toHaveLength(1);
    expect(resendCalls()).toHaveLength(1);
    expect(resendCalls()[0]!.body).toMatchObject({ email: "pat@acme.test", first_name: "Pat", last_name: "Lee" });
  }, 30_000);

  test("when a delivery fails halfway: nothing is kept, so Clerk's next try is applied", async () => {
    const t = setup();
    mirror.failNext = true;
    await expect(deliver(t, created, { id: "msg_1" })).rejects.toThrow("the write failed");
    expect(await recordedIds(t)).toEqual([]);

    const retried = await deliver(t, created, { id: "msg_1" });
    await settle(t);
    expect(await retried.text()).toBe("applied");
    expect(await mirrorRow(t, "user_1")).toMatchObject({ primaryEmail: "pat@acme.test" });
    expect(signupsCounted()).toHaveLength(1);
  });

  test("when Resend is down: Clerk still gets a 200, and only the Resend call is retried", async () => {
    const t = setup();
    resendAnswers = [500, "none", 429, 201];
    const res = await deliver(t, created, { id: "msg_1" });
    expect(res.status).toBe(200);
    await settle(t);

    expect(signupsCounted()).toHaveLength(1);
    expect(resendReports()).toMatchObject([
      { resend_status: 500, success: false },
      { resend_status: null, success: false },
      { resend_status: 429, success: false },
      { resend_status: 201, success: true },
    ]);
    expect(resendCalls()).toHaveLength(4);
    expect(resendCalls()[3]!.body).toMatchObject({ email: "pat@acme.test", first_name: "Pat", last_name: "Lee" });
  });

  test("when Resend is down and PostHog never answers: the Resend call is still retried", async () => {
    const t = setup();
    resendAnswers = [503];
    posthogAnswer = "none";
    await deliver(t, created, { id: "msg_1" });
    await vi.advanceTimersByTimeAsync(2 * 60_000);
    expect(resendCalls()).toHaveLength(2);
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

  test("and a waiting Resend retry is dropped once the product is no longer open to everyone", async () => {
    const t = setup();
    resendAnswers = [503];
    await deliver(t, created, { id: "msg_1" });
    await vi.advanceTimersByTimeAsync(1000);
    expect(resendCalls()).toHaveLength(1);

    vi.stubEnv("FES_ACCESS_MODE", "invite_only");
    await settle(t);
    expect(resendCalls()).toHaveLength(1);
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

  test.each(["invite_only", "Public", "", undefined])(
    "and not at all unless the product is open to everyone (FES_ACCESS_MODE is %j)",
    async (mode) => {
      vi.stubEnv("FES_ACCESS_MODE", mode);
      const t = setup();
      await deliver(t, created, { id: "msg_1" });
      await settle(t);
      expect(outbound).toEqual([]);
      expect(await mirrorRow(t, "user_1")).toMatchObject({ primaryEmail: "pat@acme.test" });
    },
  );
});

describe("what a delivery may contain", () => {
  beforeEach(() => vi.stubEnv("FES_ACCESS_MODE", "invite_only"));
  const known = userEvent("user.updated", { id: "user_1", email: "pat@acme.test", updatedAt: 1000 });
  const later = userEvent("user.updated", { id: "user_1", email: "pat@acme.test", updatedAt: 2000 });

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

  const pat = { primaryEmail: "pat@acme.test", primaryEmailVerified: true, name: "Pat Lee" };
  const noEmail = { primaryEmail: undefined, primaryEmailVerified: false };
  test.each<[string, object, object]>([
    [
      "an address nobody has verified",
      { email_addresses: [{ id: "idn_primary", email_address: "pat@acme.test", verification: null }] },
      { ...pat, primaryEmailVerified: false },
    ],
    ["no address at all", { primary_email_address_id: null, email_addresses: [] }, { ...pat, ...noEmail }],
    ["addresses but no primary one", { primary_email_address_id: null }, { ...pat, ...noEmail }],
    ["no last name", { last_name: null }, { ...pat, name: "Pat" }],
    ["blank names", { first_name: " ", last_name: "" }, { ...pat, name: undefined }],
    ["stray spaces in their name", { first_name: " Pat ", last_name: " Lee " }, pat],
  ])("a user with %s", async (_label, data, expected) => {
    const t = setup();
    const res = await deliver(t, { ...known, data: { ...known.data, ...data } }, { id: "msg_1" });
    expect(res.status).toBe(200);
    const { primaryEmail, primaryEmailVerified, name } = (await mirrorRow(t, "user_1"))!;
    expect({ primaryEmail, primaryEmailVerified, name }).toEqual(expected);
  });

  test.each<[string, unknown]>([
    ["a body that isn't JSON", "{"],
    ["null", null],
    ["a list", []],
    ["an event without a type", { timestamp: 2000, data: later.data }],
    ["an event without data", { type: "user.updated", timestamp: 2000 }],
    ["a user without an id", { ...later, data: { ...later.data, id: undefined } }],
    ["a user without an address list", { ...later, data: { ...later.data, email_addresses: undefined } }],
    ["an address without its text", { ...later, data: { ...later.data, email_addresses: [{ id: "idn_primary" }] } }],
    ["a user with nothing to order it by", { ...later, timestamp: undefined, data: { ...later.data, updated_at: undefined } }],
    ["a deletion without an id", { type: "user.deleted", timestamp: 2000, data: { deleted: true } }],
  ])("%s is refused, so Clerk shows the failure and nothing changes", async (_label, event) => {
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
    ["a last letter that is wrong", (valid) => `v1,${valid.slice(0, -2)}${valid.at(-2) === "A" ? "E" : "A"}=`],
    ["an empty signature", () => "v1,"],
    ["an empty header", () => ""],
  ])("is refused with %s", async (_label, signatures) => {
    const t = setup();
    const res = await deliver(t, event, { id: "msg_1", signatures });
    expect(res.status).toBe(401);
    expect(await mirrorRow(t, "user_1")).toBeNull();
  });

  test.each([
    ["6 minutes old", -6, 401],
    ["4 minutes old", -4, 200],
    ["4 minutes ahead", 4, 200],
    ["6 minutes ahead", 6, 401],
  ])("counts for 5 minutes either way: %s", async (_label, minutes, status) => {
    const t = setup();
    const res = await deliver(t, event, { id: "msg_1", offsetMs: minutes * 60_000 });
    expect(res.status).toBe(status);
  });

  test("is refused with a timestamp that isn't a number", async () => {
    const t = setup();
    const body = JSON.stringify(event);
    const signature = await svixSignature({ id: "msg_1", timestamp: Number.NaN, body });
    const headers = { "svix-id": "msg_1", "svix-timestamp": "NaN", "svix-signature": `v1,${signature}` };
    const res = await t.fetch(WEBHOOK_PATH, { method: "POST", headers, body });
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
  beforeEach(() => vi.stubEnv("FES_ACCESS_MODE", "invite_only"));
  const change = (email: string, updatedAt: number, sentAt?: number) =>
    userEvent("user.updated", { id: "user_1", email, updatedAt, sentAt });

  test("what counts is when the account changed, not when the event was made", async () => {
    const t = setup();
    await deliver(t, change("new@acme.test", 2000), { id: "msg_1" });
    const late = () => deliver(t, change("old@acme.test", 1000, 3000), { id: "msg_2" });
    expect(await (await late()).text()).toBe("stale");
    expect(await (await late()).text()).toBe("duplicate");
    expect((await mirrorRow(t, "user_1"))?.primaryEmail).toBe("new@acme.test");
  });

  /* Clerk doesn't bump updated_at on every change, and says to break a tie with
     the event's own timestamp. */
  test("of two changes with the same updated_at, the later event wins whichever lands first", async () => {
    const earlier = { event: change("old@acme.test", 1000, 1001), id: "msg_1" };
    const later = { event: change("new@acme.test", 1000, 1002), id: "msg_2" };
    for (const order of [[earlier, later], [later, earlier]]) {
      const t = setup();
      for (const { event, id } of order) expect((await deliver(t, event, { id })).status).toBe(200);
      expect((await mirrorRow(t, "user_1"))?.primaryEmail).toBe("new@acme.test");
    }
  });

  test("a row saved before we kept event timestamps takes a change with the same updated_at", async () => {
    const t = setup();
    await t.mutation(internal.membership.emailVerification.recordClerkUser, {
      subject: "user_1",
      primaryEmail: "old@acme.test",
      primaryEmailVerified: true,
      deleted: false,
      eventAt: 1000,
    });
    await deliver(t, change("new@acme.test", 1000, 1001), { id: "msg_1" });
    expect(await mirrorRow(t, "user_1")).toMatchObject({ primaryEmail: "new@acme.test", eventTimestamp: 1001 });
  });

  test("an event that doesn't say when the account changed goes by its own time", async () => {
    const t = setup();
    const undated = change("undated@acme.test", 2000);
    const event = { ...undated, data: { ...undated.data, updated_at: undefined } };
    await deliver(t, change("old@acme.test", 1000), { id: "msg_1" });
    expect(await (await deliver(t, event, { id: "msg_2" })).text()).toBe("applied");
    expect(await mirrorRow(t, "user_1")).toMatchObject({ primaryEmail: "undated@acme.test", eventAt: 2000 });
  });

  test("a deletion is final, even when it is stamped before the last change", async () => {
    const t = setup();
    await deliver(t, change("pat@acme.test", 2000), { id: "msg_1" });
    await deliver(t, userDeleted("user_1", 1000), { id: "msg_2" });
    await deliver(t, change("back@acme.test", 3000), { id: "msg_3" });
    // The last address and name stay on record. Nothing reads them after a deletion.
    expect(await mirrorRow(t, "user_1")).toMatchObject({
      deleted: true,
      primaryEmailVerified: false,
      primaryEmail: "pat@acme.test",
      name: "Pat Lee",
    });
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
