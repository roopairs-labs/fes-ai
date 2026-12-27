/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { api } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import schema from "../schema";
import { MAX_STATUS_HISTORY } from "./validators";

const modules = import.meta.glob("/convex/**/*.ts");
const { cardAttempt, create, createBound, listPage, updateStatus } = api.serviceRequests.requests;

const SEEDED_AT = Date.UTC(2026, 11, 1, 9);
const ACTED_AT = SEEDED_AT + 60_000;

const TEAM = [
  ["olivia", "owner"],
  ["adam", "admin"],
  ["mia", "member"],
  ["max", "member"],
] as const;

const details = {
  company: { name: "Bay Cold Service", phone: "415-555-0100", source: "fes" as const, slug: "bay-cold" },
  equipment: "Walk-in cooler",
  brand: "True",
  problem: "Box is at 48F and climbing.",
  urgency: "today" as const,
  zip: "94122",
  contactName: "Jo Manager",
  contactPhone: "415-555-0199",
};

async function setup() {
  const t = convexTest(schema, modules);
  const { workspaceId, elsewhere } = await t.run(async (ctx) => {
    const workspace = (name: string) =>
      ctx.db.insert("workspaces", { name, ownerUserId: "olivia", createdAt: SEEDED_AT });
    const workspaceId = await workspace("Acme Kitchens");
    const elsewhere = await workspace("Other Kitchens");
    for (const [userId, role] of TEAM) {
      await ctx.db.insert("memberships", {
        workspaceId,
        userId,
        email: `${userId}@example.test`,
        role,
        status: "active",
        createdAt: SEEDED_AT,
        updatedAt: SEEDED_AT,
      });
    }
    return { workspaceId, elsewhere };
  });
  const as = (subject: string) =>
    t.withIdentity({
      subject,
      issuer: "https://requests.test",
      tokenIdentifier: `https://requests.test|${subject}`,
    });
  const form = { ...details, workspaceId, requestKey: "form-key-0001" };
  const read = async (id: Id<"serviceRequests">) => (await t.run((ctx) => ctx.db.get(id)))!;
  const newChat = (userId: string) =>
    t.run((ctx) => ctx.db.insert("threads", { userId, title: "Cooler", createdAt: SEEDED_AT, updatedAt: SEEDED_AT }));
  return { t, as, form, read, newChat, workspaceId, elsewhere };
}

/** The coded payload a refused call carries, or null when it went through. */
async function refusal(call: Promise<unknown>) {
  const error = await call.then(
    () => null,
    (reason: unknown) => reason,
  );
  return (error as { data?: unknown } | null)?.data ?? null;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(SEEDED_AT);
});
afterEach(() => vi.useRealTimers());

describe("recording a request", () => {
  test("stores what was sent, who sent it and when", async () => {
    const { as, form, read } = await setup();
    vi.setSystemTime(ACTED_AT);
    const { _id, _creationTime, ...stored } = await read(await as("mia").mutation(create, form));
    expect(stored).toEqual({
      ...form,
      createdBy: "mia",
      status: "submitted",
      statusHistory: [{ status: "submitted", at: ACTED_AT, by: "mia" }],
      createdAt: ACTED_AT,
      updatedAt: ACTED_AT,
    });
  });

  test("a request made outside a chat is recorded without one", async () => {
    const { as, form, read } = await setup();
    const request = await read(await as("mia").mutation(createBound, { ...form, expectedCreator: "mia" }));
    expect(request).toMatchObject({ status: "submitted", createdBy: "mia" });
    expect(request).not.toHaveProperty("threadId");
  });

  test("a refusal carries a code for its cause and stores nothing more", async () => {
    const { t, as, form, elsewhere } = await setup();
    await as("mia").mutation(create, form);
    const send = (change: object) => refusal(as("mia").mutation(create, { ...form, ...change }));
    expect(await send({ requestKey: "form-key-0002", zip: "9412" })).toMatchObject({ code: "INVALID", field: "zip" });
    expect(await send({ workspaceId: elsewhere })).toMatchObject({ code: "WORKSPACE_CHANGED" });
    expect(await send({ equipment: "Oven" })).toMatchObject({ code: "REQUEST_CHANGED" });
    for (const requestKey of ["k".repeat(7), "k".repeat(73), "form key 0001"]) {
      expect(await send({ requestKey })).toMatchObject({ code: "INVALID" });
    }
    expect(await t.run((ctx) => ctx.db.query("serviceRequests").take(5))).toHaveLength(1);
  });

  test("a request key can be 8 to 72 characters", async () => {
    const { as, form } = await setup();
    for (const requestKey of ["k".repeat(8), "k".repeat(72)]) {
      expect(await refusal(as("mia").mutation(create, { ...form, requestKey }))).toBeNull();
    }
  });
});

describe("changing a request's status", () => {
  test("saves who changed it, when and why, and keeps the day it was made", async () => {
    const { as, form, read } = await setup();
    const id = await as("mia").mutation(create, form);
    const before = await read(id);
    vi.setSystemTime(ACTED_AT);
    await as("adam").mutation(updateStatus, {
      id,
      status: "contacted",
      note: "  Left a voicemail  ",
      expectedRevision: 1,
    });
    expect(await read(id)).toEqual({
      ...before,
      status: "contacted",
      statusHistory: [
        ...before.statusHistory,
        { status: "contacted", at: ACTED_AT, by: "adam", note: "Left a voicemail" },
      ],
      updatedAt: ACTED_AT,
    });
  });

  test("a note takes 500 characters; a longer one is refused and nothing changes", async () => {
    const { as, form, read } = await setup();
    const id = await as("mia").mutation(create, form);
    const before = await read(id);
    const change = (note: string) =>
      refusal(as("mia").mutation(updateStatus, { id, status: "contacted", note, expectedRevision: 1 }));
    expect(await change("n".repeat(501))).toMatchObject({ code: "INVALID", field: "note" });
    expect(await read(id)).toEqual(before);
    expect(await change("n".repeat(500))).toBeNull();
    expect((await read(id)).statusHistory[1].note).toHaveLength(500);
  });

  test("a blank note is left out of the history", async () => {
    const { as, form, read } = await setup();
    const id = await as("mia").mutation(create, form);
    await as("mia").mutation(updateStatus, { id, status: "contacted", note: "   ", expectedRevision: 1 });
    expect((await read(id)).statusHistory[1]).not.toHaveProperty("note");
  });

  test("a refusal carries a code for its cause and changes nothing", async () => {
    const { t, as, form, read } = await setup();
    const id = await as("mia").mutation(create, form);
    const before = await read(id);
    const attempt = (subject: string, status: "submitted" | "contacted" | "draft", expectedRevision = 1) =>
      refusal(as(subject).mutation(updateStatus, { id, status, expectedRevision }));
    expect(await attempt("max", "contacted")).toMatchObject({ code: "FORBIDDEN" });
    expect(await attempt("mia", "submitted")).toMatchObject({ code: "INVALID" });
    expect(await attempt("adam", "draft")).toMatchObject({ code: "INVALID" });
    expect(await attempt("mia", "contacted", -1)).toMatchObject({ code: "INVALID" });
    expect(await read(id)).toEqual(before);
    await t.run((ctx) => ctx.db.delete(id));
    expect(await attempt("mia", "contacted")).toMatchObject({ code: "NOT_FOUND" });
  });

  test("an admin who lost the role can't have a landed change confirmed by retrying it", async () => {
    const { t, as, form, read } = await setup();
    const id = await as("mia").mutation(create, form);
    const change = { id, status: "contacted", note: "Left a voicemail", expectedRevision: 1 } as const;
    await as("adam").mutation(updateStatus, change);
    await t.run(async (ctx) => {
      const seat = await ctx.db
        .query("memberships")
        .withIndex("by_user", (q) => q.eq("userId", "adam"))
        .unique();
      await ctx.db.patch(seat!._id, { role: "member" });
    });
    expect(await refusal(as("adam").mutation(updateStatus, change))).toMatchObject({ code: "STALE", revision: 2 });
    expect((await read(id)).statusHistory).toHaveLength(2);
  });

  test("a late change is stale unless it repeats the very last one", async () => {
    const { as, form, read } = await setup();
    const id = await as("mia").mutation(create, form);
    const change = (subject: string, status: "contacted" | "scheduled", expectedRevision: number) =>
      refusal(as(subject).mutation(updateStatus, { id, status, expectedRevision }));
    expect(await change("mia", "contacted", 1)).toBeNull();
    expect(await change("mia", "scheduled", 1)).toMatchObject({ code: "STALE", revision: 2 });
    expect(await change("adam", "scheduled", 2)).toBeNull();
    expect(await change("mia", "contacted", 3)).toBeNull();
    expect(await change("mia", "contacted", 1)).toMatchObject({ code: "STALE", revision: 4 });
    expect((await read(id)).statusHistory.map((entry) => entry.status)).toEqual([
      "submitted",
      "contacted",
      "scheduled",
      "contacted",
    ]);
  });

  test("a closed request with a full history can't be closed again another way", async () => {
    const { t, as, form, read } = await setup();
    const id = await as("mia").mutation(create, form);
    const full = Array.from({ length: MAX_STATUS_HISTORY + 1 }, () => ({
      status: "completed" as const,
      at: SEEDED_AT,
      by: "mia",
    }));
    await t.run((ctx) => ctx.db.patch(id, { status: "completed", statusHistory: full }));
    const before = await read(id);
    const reclose = as("adam").mutation(updateStatus, { id, status: "cancelled", expectedRevision: full.length });
    expect(await refusal(reclose)).toMatchObject({ code: "INVALID" });
    expect(await read(id)).toEqual(before);
  });

  test("a change made against no version at all is stale, not a retry of the first entry", async () => {
    const { as, form } = await setup();
    const id = await as("mia").mutation(create, form);
    const retry = as("mia").mutation(updateStatus, { id, status: "submitted", expectedRevision: 0 });
    expect(await refusal(retry)).toMatchObject({ code: "STALE", revision: 1 });
  });
});

describe("reopening a saved card", () => {
  test("refuses a card with a blank or oversized address", async () => {
    const { as, newChat, workspaceId } = await setup();
    const card = {
      workspaceId,
      expectedCreator: "mia",
      threadId: await newChat("mia"),
      savedPhase: "p".repeat(512),
      source: "fes" as const,
      companyId: "c".repeat(1024),
    };
    const open = (change: object) => as("mia").query(cardAttempt, { ...card, ...change });
    expect(await open({})).toMatchObject({ receipt: false });
    for (const change of [
      { savedPhase: "" },
      { savedPhase: "p".repeat(513) },
      { companyId: "" },
      { companyId: "c".repeat(1025) },
    ]) {
      expect(await refusal(open(change))).toMatchObject({ code: "INVALID" });
    }
  });

  test.each([
    ["in someone else's chat", "mia", "max"],
    ["opened under another account", "max", "mia"],
  ])("a card %s has no receipt to show", async (_label, expectedCreator, chatOwner) => {
    const { as, newChat, workspaceId } = await setup();
    const attempt = await as("mia").query(cardAttempt, {
      workspaceId,
      expectedCreator,
      threadId: await newChat(chatOwner),
      savedPhase: '["message",0]',
      source: "fes",
      companyId: "bay-cold",
    });
    expect(attempt).toBeNull();
  });
});

test("a page of the log holds 1 to 100 requests", async () => {
  const { as, workspaceId } = await setup();
  const page = (numItems: number) =>
    refusal(
      as("mia").query(listPage, {
        workspaceId,
        expectedActorUserId: "mia",
        paginationOpts: { numItems, cursor: null },
      }),
    );
  for (const numItems of [0, 1.5, 101]) expect(await page(numItems)).toMatchObject({ code: "INVALID" });
  for (const numItems of [1, 100]) expect(await page(numItems)).toBeNull();
});
