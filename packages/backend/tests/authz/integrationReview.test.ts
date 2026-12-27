import { describe, expect, test } from "bun:test";
import { convexTest } from "convex-test";

import { api } from "../../convex/_generated/api";
import schema from "../../convex/schema";
import { as, newBackend, PEOPLE, useAuthzEnv, type Backend } from "./lib/backend";
import { seedWorld } from "./lib/world";

/* The console's review of submitted integrations. skillReview.test.ts has the
   same for skills. */

describe("reviewing integrations (invite_only)", () => {
  useAuthzEnv("invite_only");

  test("a decision that can't be made says why", async () => {
    const t = newBackend();
    await seedWorld(t);
    const id = await t.run((ctx) =>
      ctx.db.insert("integrations", {
        userId: PEOPLE.member.subject,
        name: "Gauge log",
        author: "Acme",
        mcpUrl: "https://gauges.example.com/mcp",
        enabled: false,
        status: "pending",
        createdAt: 1,
        updatedAt: 1,
      }),
    );
    const decide = (decision: "approve" | "deny", note?: string) =>
      as(t, "staff").mutation(api.integrations.reviewRequest, { id, decision, note, updatedAt: 1 });

    for (const note of [undefined, "  "]) {
      await expect(decide("deny", note)).rejects.toMatchObject({
        data: "Give a reason for the denial.",
      });
    }
    await decide("deny", "Too vague");
    await expect(decide("approve")).rejects.toMatchObject({
      data: "This request has already been reviewed.",
    });
    await as(t, "member").mutation(api.integrations.remove, { id });
    await expect(decide("approve")).rejects.toMatchObject({
      data: "This integration was deleted, so there is nothing to review.",
    });
  });
});

describe("the sign-in fields of an integration (public)", () => {
  useAuthzEnv("public");

  test("keep a header and a label within the limits of the form", async () => {
    const t = newBackend();
    const logoId = await t.run(async (ctx) => {
      const storageId = await ctx.storage.store(new Blob(["logo"], { type: "image/png" }));
      await ctx.db.insert("uploads", {
        storageId,
        userId: PEOPLE.member.subject,
        claimedAt: Date.now(),
      });
      return storageId;
    });
    const { id } = await as(t, "member").mutation(api.integrations.create, {
      name: "Gauge log",
      author: "Acme",
      mcpUrl: "https://gauges.example.com/mcp",
      authMode: "apiKey",
      authFields: [{ key: "k".repeat(121), label: "l".repeat(61) }],
      authInstructions: "Copy it from your account page.",
      tools: [{ name: "read_gauge", description: "Reading the gauge", completed: "Read the gauge" }],
      logoId,
    });
    const row = await t.run((ctx) => ctx.db.get(id));
    expect(row?.authFields).toEqual([{ key: "k".repeat(120), label: "l".repeat(60) }]);
  });
});

describe("a queue of the largest integrations (public)", () => {
  useAuthzEnv("public");

  /** Three-byte characters up to every limit of the form. */
  const wide = (length: number) => "界".repeat(length);
  const LARGEST = {
    name: wide(60),
    author: wide(60),
    description: wide(240),
    iconSvg: `<svg>${wide(31_995)}`,
    mcpUrl: "https://gauges.example.com/mcp",
    authMode: "apiKey" as const,
    authFields: Array.from({ length: 5 }, () => ({ key: wide(120), label: wide(60) })),
    authInstructions: wide(2_000),
    tools: Array.from({ length: 40 }, () => ({
      name: wide(120),
      description: wide(500),
      completed: wide(500),
    })),
    enabled: false,
    status: "pending" as const,
    createdAt: 1,
    updatedAt: 1,
  };
  const PER_PERSON = 50;

  /** Holds every call to the limits Convex sets on one transaction. */
  const limitedBackend = (): Backend =>
    convexTest({
      schema,
      modules: {
        "/convex/_generated/api.js": () => import("../../convex/_generated/api"),
        "/convex/integrations.ts": () => import("../../convex/integrations"),
      },
      transactionLimits: true,
    });

  test("opens with several people at their limit, and reaches them all", async () => {
    const t = limitedBackend();
    const senders = ["member", "admin"] as const;
    for (const person of senders) {
      for (let sent = 0; sent < PER_PERSON; sent += 1) {
        await t.run((ctx) => ctx.db.insert("integrations", { ...LARGEST, userId: PEOPLE[person].subject }));
      }
    }

    const decided: string[] = [];
    while (decided.length < senders.length * PER_PERSON) {
      const queue = await as(t, "staff").query(api.integrations.listPendingRequests, {});
      expect(queue.length).toBeGreaterThan(0);
      for (const { id, userId, updatedAt } of queue) {
        await as(t, "staff").mutation(api.integrations.reviewRequest, {
          id,
          decision: "deny",
          note: "Too long",
          updatedAt,
        });
        decided.push(userId);
      }
    }
    // Oldest first, so each person's fifty come up in the order they were sent.
    expect(decided).toEqual(
      senders.flatMap((person) => Array<string>(PER_PERSON).fill(PEOPLE[person].subject)),
    );
    expect(await as(t, "staff").query(api.integrations.listPendingRequests, {})).toEqual([]);
  }, 60_000);
});
