/// <reference types="vite/client" />
import streaming from "@convex-dev/persistent-text-streaming/test";
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { api } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import { createDocumentBody, createHtmlBody } from "../artifactContent";
import schema from "../schema";
import { codeWithoutOwnFiles, withoutOwnFiles, withoutTaggedNames, type OwnFile } from "./ownFiles";

/* A shared chat keeps the photos and files its owner sent private, also where
   a question names one or a reply, a document or a visual shows one. */

const modules = import.meta.glob("/convex/**/*.ts");
const as = (subject: string) => ({
  subject,
  issuer: "https://test.fes.ai",
  tokenIdentifier: `https://test.fes.ai|${subject}`,
});

function setup() {
  const t = convexTest(schema, modules);
  streaming.register(t);
  return t;
}
type T = ReturnType<typeof setup>;

beforeEach(() => {
  vi.stubEnv("FES_ACCESS_MODE", "public");
});
afterEach(() => {
  vi.unstubAllEnvs();
});

const CHART = {
  type: "bar" as const,
  title: "Visits",
  categories: ["May", "June"],
  series: [{ name: "Visits", values: [2, 3] }],
};

/** The reply on the shared page, down to its cards. */
const shown = (made: string) => `It is a Model 5:\n\n*Photo. Hidden in shared chats.*\n\n![Sketch](${made})`;
const whole = (made: string) => `${shown(made)}\n\nThe cards above have the rest.`;

/** The same in a continued chat, which has a line for the weather card too. */
const noted = (words: string) => words.replace("Model 5:", "Model 5:\n\n*Weather. Hidden in shared chats.*");

/** Gus sends a photo and asks about it. The reply, a document and a visual show
 *  it again, next to a picture FES AI made. Another document and visual don't. */
async function sharedChat(t: T, suffix: string) {
  const { threadId, photo, made } = await t.run(async (ctx) => {
    const store = async (words: string) => {
      const storageId = await ctx.storage.store(new Blob([words]));
      return { storageId, url: (await ctx.storage.getUrl(storageId))! };
    };
    const photo = await store("nameplate");
    const made = await store("sketch");
    const at = { createdAt: 1, updatedAt: 1 };
    const threadId = await ctx.db.insert("threads", { userId: "gus", title: "Nameplate", ...at });
    const file = { threadId, userId: "gus", hasContent: true, status: "complete" as const, updatedAt: 1 };
    const documentId = await ctx.db.insert("documents", {
      ...file,
      title: "Unit card",
      format: "markdown",
      contentId: await createDocumentBody(ctx, `# Unit\n\n![Nameplate](${photo.url}${suffix})\n\n![Sketch](${made.url})`),
    });
    const htmlId = await ctx.db.insert("htmlArtifacts", {
      ...file,
      kind: "inline",
      title: "Unit board",
      contentId: await createHtmlBody(ctx, `<img src="${photo.url}${suffix}"><img src="${made.url}">`),
    });
    const plainDocumentId = await ctx.db.insert("documents", {
      ...file,
      title: "Checklist",
      format: "markdown",
      contentId: await createDocumentBody(ctx, "# Checklist"),
    });
    const plainHtmlId = await ctx.db.insert("htmlArtifacts", {
      ...file,
      kind: "inline",
      title: "Timer",
      contentId: await createHtmlBody(ctx, "<p>Timer</p>"),
    });
    const row = { threadId, userId: "gus" };
    const shows = `It is a Model 5:\n\n![plate-roof.jpg](${photo.url}${suffix})\n\n![Sketch](${made.url})`;
    await ctx.db.insert("messages", {
      ...row,
      role: "user",
      content: "What does @plate-roof.jpg say?",
      typed: true,
      attachments: [{ id: "att_1", name: "plate-roof.jpg", size: 9, type: "image/jpeg", storageId: photo.storageId }],
      createdAt: 1,
      updatedAt: 1,
    });
    const content = `${shows}\n\nThe cards above have the rest.`;
    await ctx.db.insert("messages", {
      ...row,
      role: "assistant",
      content,
      status: "complete",
      phases: [
        { kind: "document", documentId, op: "create", contentOffset: shows.length },
        { kind: "html", htmlId, op: "create", contentOffset: shows.length },
        { kind: "chart", chart: CHART, contentOffset: shows.length },
        { kind: "weather", place: "Hayward", contentOffset: "It is a Model 5:".length },
        { kind: "document", documentId: plainDocumentId, op: "create", contentOffset: content.length },
        { kind: "html", htmlId: plainHtmlId, op: "create", contentOffset: content.length },
      ],
      createdAt: 2,
      updatedAt: 2,
    });
    return { threadId, photo, made };
  });
  const { shareId } = await t.withIdentity(as("gus")).mutation(api.threads.shareThread, { threadId });
  return { threadId, shareId, photo: photo.url, made: made.url };
}

/** Where a reply's words are cut for its cards. */
const beforeCards = ({ content }: { content: string }, cards: { contentOffset?: number | null }[]) =>
  cards.map(({ contentOffset }) => content.slice(0, contentOffset ?? 0));

const rows = (t: T, threadId: Id<"threads">) =>
  t.run((ctx) =>
    ctx.db
      .query("messages")
      .withIndex("by_thread_created_at", (q) => q.eq("threadId", threadId))
      .collect(),
  );
/** The link each of a chat's documents and visuals has, by title. */
const savedLinks = (t: T, threadId: Id<"threads">) =>
  t.run(async (ctx) => {
    const of = async (table: "documents" | "htmlArtifacts") => {
      const files = (await ctx.db.query(table).collect()).filter((file) => file.threadId === threadId);
      return Object.fromEntries(files.map(({ title, shortId }) => [title, shortId!]));
    };
    return { documents: await of("documents"), visuals: await of("htmlArtifacts") };
  });
const words = (messages: Pick<Doc<"messages">, "content">[]) => messages.map(({ content }) => content);

test("a note at the end of a sentence has one full stop", () => {
  const link = "https://files.example/roof";
  const files = [{ name: "roof.jpg", photo: true, links: [link] }];
  const shown = (text: string) => withoutOwnFiles(text, files);

  expect(shown(`See [the roof](${link}). Then call.`)).toBe("See *Photo. Hidden in shared chats*. Then call.");
  expect(shown(`See [the roof](${link}:). Then call.`)).toBe("See *Photo. Hidden in shared chats*. Then call.");
  expect(shown(`It's at ${link}, by the door.`)).toBe("It's at Photo. Hidden in shared chats, by the door.");
  expect(shown(`![Roof](${link})\n\nCall first.`)).toBe("*Photo. Hidden in shared chats.*\n\nCall first.");
});

describe.each([
  ["as stored", ""],
  ["with a trailing colon", ":"],
])("a photo its owner sent, referenced %s", (_format, suffix) => {
  test("stays out of the share page, and the rest shows", async () => {
    const t = setup();
    const { shareId, photo, made } = await sharedChat(t, suffix);
    const page = (await t.query(api.threads.getSharedThread, { shareId, sandboxedPreview: true }))!;

    expect(words(page.messages)).toEqual([
      "What does @photo say?",
      whole(made),
    ]);
    const reply = page.messages[1]!;
    expect(beforeCards(reply, reply.artifacts)).toEqual([shown(made), shown(made), whole(made), whole(made)]);
    expect(beforeCards(reply, reply.charts)).toEqual([shown(made)]);
    expect(beforeCards(reply, reply.leftOut)).toEqual(["It is a Model 5:"]);
    const [document] = Object.values(page.documents);
    expect(document!.content).toBe(`# Unit\n\n*Photo. Hidden in shared chats.*\n\n![Sketch](${made})`);
    const [visual] = Object.values(page.visualizations);
    expect(visual!.content).toMatch(/^<img src="data:image\/svg\+xml,[^"]+%3E"><img src="/);
    expect(visual!.content).toContain(made);
    expect(JSON.stringify(page)).not.toContain(photo);
    expect(JSON.stringify(page)).not.toContain("plate-roof");
  });

  test("stays out of a continued chat and its files", async () => {
    const t = setup();
    const { shareId, photo, made } = await sharedChat(t, suffix);
    const { threadId } = await t.withIdentity(as("ann")).mutation(api.threads.forkSharedThread, { shareId });
    const { shareId: again } = await t.withIdentity(as("ann")).mutation(api.threads.shareThread, { threadId });

    const [question, reply] = await rows(t, threadId as Id<"threads">);
    expect(question!.content).toBe("What does @photo say?");
    expect(reply!.content).toBe(noted(whole(made)));
    expect(beforeCards(reply!, reply!.phases!)).toEqual([noted(shown(made)), noted(shown(made)), noted(shown(made)), noted(whole(made)), noted(whole(made))]);
    const copy = JSON.stringify(await t.query(api.threads.getSharedThread, { shareId: again, sandboxedPreview: true }));
    expect(copy).toContain(made);
    expect(copy).not.toContain(photo);
    expect(copy).not.toContain("plate-roof");
  });

  test("leaves a document or visual that shows it without a link of its own", async () => {
    const t = setup();
    const { threadId, shareId } = await sharedChat(t, suffix);
    const { documents, visuals } = await savedLinks(t, threadId as Id<"threads">);
    const links = async (sandboxedPreview?: boolean) => {
      const page = (await t.query(api.threads.getSharedThread, { shareId, sandboxedPreview }))!;
      return [page.documents, page.visualizations].map((files) =>
        Object.fromEntries(Object.values(files).map(({ title, shortId }) => [title, shortId])),
      );
    };
    expect(await links(true)).toEqual([
      { "Unit card": null, Checklist: documents.Checklist },
      { "Unit board": null, Timer: visuals.Timer },
    ]);
    // A tab from before the sandboxed preview only gets visuals with a link.
    expect(await links()).toEqual([{ "Unit card": null, Checklist: documents.Checklist }, { Timer: visuals.Timer }]);
  });

  test("a continued chat has links to its own copies, which don't show it", async () => {
    const t = setup();
    const { threadId: from, shareId, photo } = await sharedChat(t, suffix);
    const { threadId } = await t.withIdentity(as("ann")).mutation(api.threads.forkSharedThread, { shareId });
    const { shareId: again } = await t.withIdentity(as("ann")).mutation(api.threads.shareThread, { threadId });

    const theirs = await savedLinks(t, from as Id<"threads">);
    const copies = await savedLinks(t, threadId as Id<"threads">);
    const copied = JSON.stringify([
      await rows(t, threadId as Id<"threads">),
      copies,
      await t.query(api.threads.getSharedThread, { shareId: again, sandboxedPreview: true }),
    ]);
    for (const link of [...Object.values(theirs.documents), ...Object.values(theirs.visuals)]) {
      expect(copied).not.toContain(link);
    }
    const document = await t.query(api.documents.getSharedDocument, { shortId: copies.documents["Unit card"]! });
    const visual = await t.query(api.html.getSharedArtifact, { shortId: copies.visuals["Unit board"]! });
    expect(document).toMatchObject({ title: "Unit card" });
    expect(visual).toMatchObject({ title: "Unit board" });
    expect(JSON.stringify([document, visual])).not.toContain(photo);
  });

  test("still shows in the owner's own chat", async () => {
    const t = setup();
    const { threadId, photo } = await sharedChat(t, suffix);
    const [question, reply] = words(await rows(t, threadId as Id<"threads">));
    expect(question).toContain("@plate-roof.jpg");
    expect(reply).toContain(`](${photo}${suffix})`);
  });
});

const LINK = "https://files.example/api/storage/1f2e";
const PHOTO: OwnFile = { name: "plate (2).jpg", photo: true, links: [LINK] };
const FILE: OwnFile = { name: "plate", photo: false, links: ["https://files.example/api/storage/9a8b"] };

test.each([
  ["a picture", `See ![plate](${LINK}) here`, "See *Photo. Hidden in shared chats.* here"],
  ["a picture with a title and brackets", `![plate [roof]](${LINK} "Plate")`, "*Photo. Hidden in shared chats.*"],
  ["an angle-wrapped picture with a title", `![plate](<${LINK}:> "Plate")`, "*Photo. Hidden in shared chats.*"],
  ["a link", `[Open it](${LINK})`, "*Photo. Hidden in shared chats.*"],
  ["a picture that is a link", `[![plate](${LINK})](${LINK})`, "*Photo. Hidden in shared chats.*"],
  ["the address by itself", `<${LINK}> or ${LINK}`, "Photo. Hidden in shared chats. or Photo. Hidden in shared chats."],
  ["a file", `[Invoice](${FILE.links[0]})`, "*File. Hidden in shared chats.*"],
  ["a file with a trailing colon", `[Invoice](${FILE.links[0]}:)`, "*File. Hidden in shared chats.*"],
  ["another picture", "![Sketch](https://files.example/api/storage/77)", "![Sketch](https://files.example/api/storage/77)"],
  ["another picture with a trailing colon", "![Sketch](https://files.example/api/storage/77:)", "![Sketch](https://files.example/api/storage/77:)"],
])("writing: %s", (_what, text, shown) => {
  expect(withoutOwnFiles(text, [PHOTO, FILE])).toBe(shown);
});

test("code gets a stand-in for a photo and an empty link for a file", () => {
  const code = `<img src='${LINK}'><a href="${FILE.links[0]}">Invoice</a>`;
  expect(codeWithoutOwnFiles(code, [PHOTO, FILE])).toMatch(/^<img src='data:image\/svg\+xml,[^'"()]+'><a href="#">Invoice<\/a>$/);
});

test("a tagged name is only replaced where it is the whole name", () => {
  expect(withoutTaggedNames("@plate (2).jpg, @plate and @plates, mail gus@plate.example", [FILE, PHOTO])).toBe(
    "@photo, @file and @plates, mail gus@plate.example",
  );
});
