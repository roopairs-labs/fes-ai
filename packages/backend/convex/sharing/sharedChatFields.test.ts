/// <reference types="vite/client" />
import streaming from "@convex-dev/persistent-text-streaming/test";
import { convexTest } from "convex-test";
import { afterEach, expect, test, vi } from "vitest";

import { api } from "../_generated/api";
import schema from "../schema";

/* The share page is for whoever has the link. It says what was said, and
   nothing of how an answer was made or what someone attached. */

const modules = import.meta.glob("/convex/**/*.ts");

afterEach(() => vi.unstubAllEnvs());

test("a shared chat sends each message's words and nothing else about it", async () => {
  vi.stubEnv("FES_ACCESS_MODE", "public");
  const t = convexTest(schema, modules);
  streaming.register(t);
  await t.run(async (ctx) => {
    const threadId = await ctx.db.insert("threads", {
      userId: "gus",
      title: "Walk-in cooler",
      shareId: "sharedchat01",
      createdAt: 1,
      updatedAt: 1,
    });
    await ctx.db.insert("messages", {
      threadId,
      userId: "gus",
      role: "user",
      content: "What does a new fan motor cost?",
      attachments: [{ id: "file", name: "Paid invoice.pdf", size: 98765, type: "application/pdf", text: "Paid $90." }],
      createdAt: 1,
      updatedAt: 1,
    });
    await ctx.db.insert("messages", {
      threadId,
      userId: "gus",
      role: "assistant",
      content: "About $140.",
      status: "complete",
      phases: [
        { kind: "thought", durationMs: 5, text: "They paid $90 last time." },
        { kind: "search", sources: 1, query: "fan motor price", items: [{ url: "https://shop.example.com", title: "Shop" }] },
        { kind: "fetch", sources: 1, items: [{ url: "https://shop.example.com/motor", title: "Motor" }] },
        { kind: "weather", place: "San Diego", latitude: 32.7157, longitude: -117.1611 },
        { kind: "mcp", server: "Mail", tool: "list_messages", ok: false, error: "No such label: Invoices" },
        { kind: "history", query: "fan motor", matches: 2 },
        { kind: "approval", server: "Mail", tool: "send_email", arguments: '{"to":"jordan@example.com"}', decision: "denied" },
      ],
      createdAt: 2,
      updatedAt: 2,
    });
  });

  const shared = await t.query(api.threads.getSharedThread, { shareId: "sharedchat01" });
  expect(shared?.messages.map(({ role, content }) => [role, content])).toEqual([
    ["user", "What does a new fan motor cost?"],
    ["assistant", "About $140."],
  ]);
  const sent = JSON.stringify(shared);
  for (const kept of ["invoice", "98765", "application/pdf", "$90", "fan motor price", "shop.example.com", "San Diego", "32.7", "Mail", "No such label", "jordan"]) {
    expect(sent).not.toContain(kept);
  }
});
