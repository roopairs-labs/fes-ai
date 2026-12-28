/// <reference types="vite/client" />
import streaming from "@convex-dev/persistent-text-streaming/test";
import { convexTest } from "convex-test";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { api } from "../_generated/api";
import type { Doc } from "../_generated/dataModel";
import schema from "../schema";

/* A shared chat doesn't show company lists and the like. It says one was there,
   and nothing that was in it. */

const modules = import.meta.glob("/convex/**/*.ts");
const GUS = { subject: "gus", tokenIdentifier: "test|gus" };
type Phase = NonNullable<Doc<"messages">["phases"]>[number];

const SECRET = "Bay Master, 415-555-0199, near 94539";
const fes = { input: { zip: "94539" }, output: SECRET };

/** What the share page has for a reply with these cards. */
async function shared(phases: Phase[], content = "The list above has their numbers.") {
  const t = convexTest(schema, modules);
  streaming.register(t);
  const threadId = await t.run(async (ctx) => {
    const threadId = await ctx.db.insert("threads", { userId: "gus", title: "Coolers", createdAt: 1, updatedAt: 1 });
    await ctx.db.insert("messages", {
      threadId,
      userId: "gus",
      role: "assistant",
      status: "complete",
      content,
      phases,
      createdAt: 1,
      updatedAt: 1,
    });
    return threadId;
  });
  const { shareId } = await t.withIdentity(GUS).mutation(api.threads.shareThread, { threadId });
  return (await t.query(api.threads.getSharedThread, { shareId }))!;
}

beforeEach(() => {
  vi.stubEnv("FES_ACCESS_MODE", "public");
});
afterEach(() => {
  vi.unstubAllEnvs();
});

test("a card that isn't shown is named where it was, without a word of what it said", async () => {
  const page = await shared([
    { kind: "fes_listings", fes, contentOffset: 0 },
    { kind: "fes_listings", fes, contentOffset: 0 },
    { kind: "fes_products", fes, contentOffset: 14 },
    { kind: "weather", place: SECRET, contentOffset: 14 },
    { kind: "fes_company", fes },
  ]);

  expect(page.messages[0]!.leftOut).toEqual([
    { name: "Company list", contentOffset: 0, index: 0 },
    { name: "Product list", contentOffset: 14, index: 2 },
    { name: "Weather", contentOffset: 14, index: 3 },
    { name: "Company profile", contentOffset: null, index: 4 },
  ]);
  for (const detail of ["Bay Master", "555", "94539"]) expect(JSON.stringify(page)).not.toContain(detail);
});

test("thinking, sources, apps, requests to act and cards that never came aren't mentioned", async () => {
  const page = await shared([
    { kind: "thought", durationMs: 5, text: SECRET },
    { kind: "search", sources: 1, query: SECRET },
    { kind: "history", query: SECRET, matches: 2 },
    { kind: "mcp", server: "Field Mail", tool: "send_mail", ok: true },
    { kind: "fes_listings", error: SECRET },
    { kind: "fes_listings", pending: true },
  ]);

  expect(page.messages[0]!.leftOut).toEqual([]);
  expect(JSON.stringify(page)).not.toMatch(/Bay Master|Field Mail|send_mail/);
});

test("a reply that is only such a card still shows that it was there", async () => {
  const page = await shared([{ kind: "fes_locator", fes }], "");
  expect(page.messages.map(({ leftOut }) => leftOut)).toEqual([[{ name: "Company list", contentOffset: null, index: 0 }]]);
});
