/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";

import { internal } from "../_generated/api";
import type { Doc } from "../_generated/dataModel";
import schema from "../schema";

/* A turn sends the chat back to the model, files included. A chat can outgrow
   both the model and what one query may read (16 MiB), and then every new
   message failed. What was typed stays; the oldest files give way. */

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

/** A model an admin added in the console. */
const consoleModel = (t: T, model: { slug: string; tier?: "Basic"; imageOutput?: boolean; contextLength: number }) =>
  t.run((ctx) =>
    ctx.db.insert("models", {
      slug: model.slug,
      displayName: "Small",
      company: "Acme",
      modelName: "Small",
      tier: model.tier,
      enabled: true,
      capabilities: { vision: false, files: false, audio: false, reasoning: false, tools: true, imageOutput: model.imageOutput ?? false, contextLength: model.contextLength },
      createdAt: 1,
      updatedAt: 1,
    }),
  );

describe("a chat too long to send whole", () => {
  test("17 messages of a megabyte still get a reply, to the newest one", async () => {
    const t = setup();
    await chat(t, [...Array.from({ length: 17 }, (_, i) => question(`old ${i}`, file(`manual-${i}.txt`, words(990_000)))), question("which fuse is it?")], "Basic");

    const text = await sent(t);

    expect(text).toContain("which fuse is it?");
    expect(text).not.toContain("old 0");
    expect(text).toContain(START_IS_MISSING);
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

  test.each([[300, 10], [1_000, 1]])("cards take room even though they hold no text (%i replies, %i each)", async (replies, cards) => {
    const t = setup();
    const card = { kind: "mcp" as const, server: "Mail", tool: "search", ok: true };
    await chat(t, [question("the start"), ...Array<Row>(replies).fill({ ...answer("Done."), phases: Array(cards).fill(card) }), question("which fuse is it?")], "Basic");

    const text = await sent(t);

    expect(text).toContain("which fuse is it?");
    expect(text).toContain(START_IS_MISSING);
  });

  test("replies with many steps don't push out what was typed", async () => {
    const t = setup();
    const thought = { kind: "thought" as const, durationMs: 900, text: "Checking the parts list first." };
    const lookup = { kind: "mcp" as const, server: "Mail", tool: "search", ok: true };
    const turn = [{ ...answer("It is in stock."), phases: Array(6).fill([thought, lookup]).flat() }, question("And this one?")];
    await chat(t, [question("the start"), ...Array<Row[]>(150).fill(turn).flat()], "Basic");

    const text = await sent(t);

    expect(text).toContain("the start");
    expect(text).not.toContain(START_IS_MISSING);
  });

  const photo = (name: string) => ({ id: name, name, size: 1, type: "image/jpeg", data: "data:image/jpeg;base64,AA==" });
  const photos = (count: number): Row => ({ role: "user", content: "And these?", attachments: Array(count).fill(photo("unit.jpg")) });

  test("the oldest photos are only named once there are too many", async () => {
    const t = setup();
    await chat(t, [{ ...photos(1), attachments: [photo("first.jpg")] }, ...Array<Row>(20).fill(photos(10)), { ...photos(1), attachments: [photo("last.jpg")] }], "Basic");

    const { messages } = await requestFor(t);
    const parts = messages.flatMap(({ content }) => (typeof content === "string" ? [] : content));

    expect(JSON.stringify(parts)).toContain("Attachment omitted: first.jpg");
    expect(JSON.stringify(parts)).not.toContain("Attachment omitted: last.jpg");
    // A square one takes 3,136 tokens, and this model takes 262,144 in all.
    expect(parts.filter((part) => part.type === "image").length * 3_136).toBeLessThan(240_000);
  });

  test("naming files takes room too", async () => {
    const t = setup();
    await chat(t, [question("the start"), ...Array<Row>(140).fill(photos(10)), question("which fuse is it?")], "Basic");

    const text = await sent(t);

    expect(text).toContain("which fuse is it?");
    expect(text).toContain(START_IS_MISSING);
  });

  test("pictures the model made take no room from files, because they aren't sent", async () => {
    const t = setup();
    const painted: Row = { ...answer("Here it is."), attachments: [photo("generated-image.png")] };
    await chat(t, [question("read this", file("manual.txt", words(200_000))), ...Array<Row>(100).fill(painted), question("which fuse is it?")], "Basic");

    const text = await sent(t);

    expect(text).toContain("BEGIN ATTACHMENT: manual.txt");
    expect(text).not.toContain("cut here");
  });

  test("what was typed goes, however little room the files leave", async () => {
    const t = setup();
    await chat(t, [question("unit 4 is on the north roof"), answer("Noted."), question("read this", file("manual.txt", words(990_000))), answer("Read it."), question("which unit?")], "Basic");

    const text = await sent(t);

    expect(text).toContain("unit 4 is on the north roof");
    expect(text).toContain("Read it.");
    expect(text).toContain("cut here");
    expect(text).not.toContain(START_IS_MISSING);
  });

  test("what was typed goes only as far as the newest file still finds room", async () => {
    const t = setup();
    await chat(t, [question("the start"), answer(words(400_000)), answer(words(400_000)), question("what does this say?", file("b.txt", words(100_000)))], "Basic");

    const text = await sent(t);

    expect(text).toContain(START_IS_MISSING);
    expect(text).not.toContain("the start\"");
    expect(text).toContain("BEGIN ATTACHMENT: b.txt");
    expect(text).not.toContain("cut here");
  });

  const manuals = ["a.txt", "b.txt", "c.txt"].flatMap((name) => [question(`read ${name}`, file(name, words(400_000))), answer(`Read ${name}.`)]);

  test("the oldest file gives way first, and is sent once it's attached again", async () => {
    const [before, after] = [setup(), setup()];
    await chat(before, [...manuals, question("which fuse is it?")], "Basic");
    await chat(after, [...manuals, question("here it is again", file("a.txt", words(400_000)))], "Basic");

    const text = await sent(before);
    expect(text).toContain("Attachment omitted: a.txt");
    expect(text).toContain("ask the user to attach it again");
    expect(text).toContain("BEGIN ATTACHMENT: b.txt");
    expect(text).toContain("BEGIN ATTACHMENT: c.txt");
    expect(await sent(after)).toContain("BEGIN ATTACHMENT: a.txt");
  });

  test("the start of a long chat stays the same from one turn to the next", async () => {
    const [before, after] = [setup(), setup()];
    const rows = [question("read this", file("manual.txt", words(990_000))), answer("Read it."), question("which fuse is it?")];
    await chat(before, rows, "Basic");
    await chat(after, [...rows, answer(words(5_000)), question("and the relay?")], "Basic");

    const { messages } = await requestFor(before);

    expect(JSON.stringify(messages)).toContain("cut here");
    expect((await requestFor(after)).messages.slice(0, messages.length)).toEqual(messages);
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
    const threadId = await chat(t, [question("the start"), answer("Hello."), question(words(900_000)), answer("May I send it?"), question("Approved.")], "Basic");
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

  const bigManual = { ...file("manual.pdf", words(900_000)), size: 3 * MB };

  test("on a free plan, a file over the cap takes no room from what came before it", async () => {
    const t = setup();
    await chat(t, [question("these are the units", file("units.txt", words(1_000))), answer("Noted."), question("read this", bigManual), answer("Read it."), question("which unit?")], "Basic");

    // The first read doesn't know the plan. This is what asks for the second.
    expect((await requestFor(t)).hasOversizedHistory).toBe(true);
    const text = await sent(t, true);

    expect(text).toContain("BEGIN ATTACHMENT: units.txt");
    expect(text).toContain("Free plan attachments are limited to 1 MB");
  });

  test("on a free plan, a file over the cap isn't asked for again when the chat is full", async () => {
    const t = setup();
    await chat(t, [question("read this", bigManual), answer("Read it."), question("and this", file("b.txt", words(900_000)))], "Basic");

    const text = await sent(t, true);

    expect(text).toContain("cut here");
    expect(text).toContain("Free plan attachments are limited to 1 MB");
    expect(text).not.toContain("attach it again");
  });

  test("a model picked in the console goes by its own limit", async () => {
    const t = setup();
    await consoleModel(t, { slug: "acme/small", tier: "Basic", contextLength: 32_000 });
    await chat(t, [question("what does this say?", file("manual.txt", words(200_000)))], "Basic");

    const text = await sent(t);

    expect(text).toContain("cut here");
    expect(text.length).toBeLessThan(100_000);
  });

  test.each([
    ["Max", "Basic", 900_000],
    ["Auto", "Max", 2_400_000],
  ])("%s takes more than %s, and is sent more", async (larger, smaller, size) => {
    const manuals = Array.from({ length: size / 300_000 }, (_, i) => question("read this", file(`manual-${i}.txt`, words(300_000))));
    const [large, small] = [setup(), setup()];
    await chat(large, manuals, larger);
    await chat(small, manuals, smaller);

    expect(await sent(large)).not.toMatch(/cut here|left out/);
    expect(await sent(small)).toMatch(/cut here|left out/);
  });
});

/* A picture turn isn't sent the chat. It looks for the last picture in it. */
describe("a picture turn in a long chat", () => {
  test.each([
    ["the Image model", "Image"],
    ["a picture model from the console", "acme/paint"],
  ])("finds the last picture with %s", async (_who, model) => {
    const t = setup();
    await consoleModel(t, { slug: "acme/paint", imageOutput: true, contextLength: 32_000 });
    const storageId = await t.run((ctx) => ctx.storage.store(new Blob(["png"], { type: "image/png" })));
    const picture = { id: "p", name: "generated-image.png", size: 3, type: "image/png", storageId };
    await chat(
      t,
      [
        question("paint a walk-in cooler"),
        { ...answer(""), attachments: [picture] },
        ...Array.from({ length: 6 }, (_, i) => question(words(150_000), file(`manual-${i}.txt`, words(200_000)))),
        question("make that picture brighter"),
      ],
      model,
    );

    const { imageRequest } = await requestFor(t);

    expect(imageRequest.prompt).toBe("make that picture brighter");
    expect(imageRequest.lastGeneratedImage?.name).toBe("generated-image.png");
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
