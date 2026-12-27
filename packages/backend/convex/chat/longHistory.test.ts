/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";

import { internal } from "../_generated/api";
import type { Doc } from "../_generated/dataModel";
import schema from "../schema";

/* A turn sends the chat back to the model, files included. A chat can outgrow
   both the model and what one query may read (16 MiB), and then every new
   message failed. The newest messages go; the start is left out. */

const modules = import.meta.glob("/convex/**/*.ts");
// Refuses a query that reads more than Convex allows.
const setup = () => convexTest({ schema, modules, transactionLimits: true });
type T = ReturnType<typeof setup>;
type Row = Partial<Doc<"messages">> & Pick<Doc<"messages">, "role" | "content">;

const MB = 1_000_000;
const file = (name: string, text: string) => ({ id: name, name, size: text.length, type: "text/plain", text });
const words = (chars: number) => "check the fan motor and ".repeat(Math.ceil(chars / 24)).slice(0, chars);
const numbers = (chars: number) => "2026-12-10T01:10:00,12.34,56.78\n".repeat(Math.ceil(chars / 32)).slice(0, chars);

/** A chat whose next reply is about to be written by `model`. */
async function chat(t: T, rows: Row[], model = "Auto") {
  const threadId = await t.run((ctx) =>
    ctx.db.insert("threads", { userId: "ann", title: "Walk-in", createdAt: 1, updatedAt: 1 }),
  );
  // One write each: a mutation has a size limit of its own.
  for (const [at, row] of [...rows, { role: "assistant" as const, content: "", status: "streaming" as const, streamId: "next", model }].entries()) {
    await t.run((ctx) => ctx.db.insert("messages", { threadId, userId: "ann", createdAt: at + 1, updatedAt: at + 1, ...row }));
  }
  return threadId;
}

const requestFor = (t: T, freePlan?: boolean) =>
  t.query(internal.inference.getRequestForStream, { streamId: "next", userId: "ann", freePlan });
const sent = async (t: T, freePlan?: boolean) => JSON.stringify((await requestFor(t, freePlan)).messages);

const question = (content: string, ...attachments: ReturnType<typeof file>[]): Row => ({
  role: "user",
  content,
  ...(attachments.length > 0 ? { attachments } : {}),
});
const answer = (content: string): Row => ({ role: "assistant", content, status: "complete" });

const START_IS_MISSING = "Earlier messages in this chat are left out";

describe("a chat too long to send whole", () => {
  test("17 messages of a megabyte still get a reply, to the newest one", async () => {
    const t = setup();
    await chat(t, [...Array.from({ length: 17 }, (_, i) => question(`old ${i}`, file(`manual-${i}.txt`, words(990_000)))), question("which fuse is it?")]);

    const text = await sent(t);

    expect(text).toContain("which fuse is it?");
    expect(text).not.toContain("old 0");
    expect(text.length).toBeLessThan(MB);
  });

  test("replies with heavy cards still get a reply", async () => {
    const t = setup();
    const card = { kind: "thought" as const, durationMs: 1, text: "t".repeat(900_000) };
    await chat(t, [...Array.from({ length: 20 }, (_, i) => ({ ...answer(`answer ${i}`), phases: [card] })), question("which fuse is it?")]);

    const text = await sent(t);

    expect(text).toContain("which fuse is it?");
    expect(text).toContain("answer 19");
    expect(text).not.toContain("answer 0\"");
  });

  test.each([
    ["approved actions", { kind: "approval" as const, server: "Mail", tool: "send", arguments: words(8_000), decision: "approved" as const, outcome: "executed" as const }],
    ["pictures", { kind: "image" as const, prompt: words(8_000), images: ["https://files.test/a.png"], ok: true }],
  ])("%s count with the text they send again", async (_cards, card) => {
    const t = setup();
    await chat(t, [...Array.from({ length: 120 }, (_, i) => ({ ...answer(`answer ${i}`), phases: [card] })), question("which fuse is it?")], "Basic");

    const text = await sent(t);

    expect(text).toContain("which fuse is it?");
    expect(text).toContain(START_IS_MISSING);
    expect(text.length).toBeLessThan(900_000);
  });

  test.each<[string, Row]>([
    ["cards", { ...answer("Done."), phases: Array.from({ length: 10 }, () => ({ kind: "mcp" as const, server: "Mail", tool: "search", ok: true })) }],
    ["photos", { role: "user", content: "And this one?", attachments: [{ id: "unit.jpg", name: "unit.jpg", size: 1, type: "image/jpeg" }] }],
  ])("%s take room even though they hold no text", async (_what, row) => {
    const t = setup();
    await chat(t, [question("the start"), ...Array<Row>(200).fill(row), question("which fuse is it?")], "Basic");

    const text = await sent(t);

    expect(text).toContain("which fuse is it?");
    expect(text).toContain(START_IS_MISSING);
  });

  test("the model is told the start is missing", async () => {
    const t = setup();
    await chat(t, [question("the start", file("manual.txt", words(900_000))), answer("Read it."), question("and now?", file("b.txt", words(900_000)))]);

    const text = await sent(t);

    expect(text).toContain(START_IS_MISSING);
    expect(text).not.toContain("the start\"");
  });

  test("a file that doesn't fit is cut, and says so", async () => {
    const t = setup();
    await chat(t, [question("what does this say?", file("readings.csv", numbers(900_000)))], "Basic");

    const text = await sent(t);

    expect(text).toContain("what does this say?");
    expect(text).toContain("BEGIN ATTACHMENT: readings.csv");
    expect(text).toContain("cut here");
    // Numbers take far more of the model's room than words do.
    expect(text.length).toBeLessThan(300_000);
    expect(text).not.toContain(START_IS_MISSING);
  });

  test("a file is cut where the room ends, even when its numbers come first", async () => {
    const t = setup();
    await chat(t, [question("what does this say?", file("workbook.csv", numbers(300_000) + words(600_000)))], "Basic");

    const text = await sent(t);

    // The numbers alone fill the room.
    expect(text).toContain("cut here");
    expect(text).not.toContain("check the fan motor");
  });

  // The two put the emojis one character apart, so a cut by length splits one.
  test.each(["", "x"])("a cut never leaves half an emoji, which Convex refuses (after %j)", async (start) => {
    const t = setup();
    await chat(t, [question("what does this say?", file("log.txt", start + "🔧".repeat(250_000)))], "Basic");

    const text = await sent(t);

    expect(text).toContain("cut here");
    // JSON writes half of one as an escape, and a whole one as it is.
    expect(text).not.toMatch(/\\ud[89a-f]/);
  });

  test("a file with no room left is still named", async () => {
    const t = setup();
    await chat(t, [question("compare these", file("a.csv", numbers(500_000)), file("b.csv", numbers(400_000)))], "Basic");

    const text = await sent(t);

    expect(text).toContain("BEGIN ATTACHMENT: a.csv");
    expect(text).toContain("Attachment omitted: b.csv");
  });

  test("the newest message goes whole, however long it is", async () => {
    const t = setup();
    await chat(t, [question("the start"), answer("Hello."), question(words(900_000))], "Basic");

    const text = await sent(t);

    expect(text).toContain(words(900_000));
    expect(text).toContain(START_IS_MISSING);
  });

  test("the newest question goes even when an approved action came after it", async () => {
    const t = setup();
    const threadId = await chat(t, [question("the start"), answer("Hello."), question(words(900_000)), answer("May I send it?"), question("Approved.")]);
    await t.run(async (ctx) => {
      const rows = await ctx.db.query("messages").collect();
      const approvalContinuation = await ctx.db.insert("agentApprovals", {
        userId: "ann",
        threadId,
        assistantId: rows[3]!._id,
        agentKey: "chat:plain",
        agentName: "FES AI",
        integration: "Mail",
        tool: "send",
        arguments: "{}",
        status: "approved",
        createdAt: 1,
      });
      await ctx.db.patch(rows[4]!._id, { approvalContinuation });
    });

    const text = await sent(t);

    expect(text).toContain(words(900_000));
    expect(text).toContain("Approved.");
    expect(text).not.toContain("Hello.");
  });

  test("on a free plan, a file over the cap takes no room from what came before it", async () => {
    const t = setup();
    const manual = { ...file("manual.pdf", words(900_000)), size: 3 * MB };
    await chat(t, [question("unit 4 is on the north roof"), answer("Noted."), question("read this", manual), answer("Read it."), question("which unit?")]);

    // The first read doesn't know the plan. This is what asks for the second.
    expect((await requestFor(t)).hasOversizedHistory).toBe(true);
    const text = await sent(t, true);

    expect(text).toContain("unit 4 is on the north roof");
    expect(text).toContain("Free plan attachments are limited to 1 MB");
    expect(text).not.toContain(START_IS_MISSING);
  });

  test("a model picked in the console goes by its own limit", async () => {
    const t = setup();
    await t.run((ctx) =>
      ctx.db.insert("models", {
        slug: "acme/small",
        displayName: "Small",
        company: "Acme",
        modelName: "Small",
        tier: "Basic",
        enabled: true,
        capabilities: { vision: false, files: false, audio: false, reasoning: false, tools: true, imageOutput: false, contextLength: 32_000 },
        createdAt: 1,
        updatedAt: 1,
      }),
    );
    await chat(t, [question("what does this say?", file("manual.txt", words(200_000)))], "Basic");

    const text = await sent(t);

    expect(text).toContain("cut here");
    expect(text.length).toBeLessThan(100_000);
  });

  test("a model that takes more is sent more", async () => {
    const big = [question("what does this say?", file("manual.txt", words(900_000)))];
    const [basic, max] = [setup(), setup()];
    await chat(basic, big, "Basic");
    await chat(max, big, "Max");

    expect(await sent(basic)).toContain("cut here");
    expect(await sent(max)).not.toContain("cut here");
  });
});

test("a chat that fits goes whole, with no note", async () => {
  const t = setup();
  await chat(t, [question("first", file("a.txt", words(200_000))), answer("Read it."), question("second", file("b.txt", words(200_000))), answer("Read that too."), question("third")]);

  const { messages } = await requestFor(t);
  const text = JSON.stringify(messages);

  expect(messages.map((message) => message.role)).toEqual(["user", "assistant", "user", "assistant", "user"]);
  expect(text).toContain("first");
  expect(text).not.toContain("left out");
  expect(text).not.toContain("cut here");
});

test("a chat with more documents and pages than one query can read still gets a reply", async () => {
  const t = setup();
  const threadId = await chat(t, [question("edit the newest one")]);
  for (let i = 0; i < 50; i += 1) {
    await t.run(async (ctx) => {
      const row = { threadId, userId: "ann", title: `Page ${i}`, hasContent: true, status: "complete" as const, updatedAt: i + 1 };
      await ctx.db.insert("documents", { ...row, title: `Document ${i}`, contentId: await ctx.db.insert("documentContents", { content: "d".repeat(200_000) }) });
      await ctx.db.insert("htmlArtifacts", { ...row, kind: "full", contentId: await ctx.db.insert("htmlArtifactContents", { content: "p".repeat(400_000) }) });
    });
  }

  const { threadDocuments, threadHtmlArtifacts } = await requestFor(t);

  expect(threadDocuments).toHaveLength(50);
  expect(threadHtmlArtifacts).toHaveLength(50);
  expect(threadDocuments[0]).toMatchObject({ title: "Document 49", content: "d".repeat(200_000) });
  expect(threadHtmlArtifacts[0]).toMatchObject({ title: "Page 49", content: "p".repeat(400_000) });
});
