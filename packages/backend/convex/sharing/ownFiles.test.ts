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

/** Gus sends a photo and asks about it. The reply, a document and a visual show
 *  it again, next to a picture FES AI made. */
async function sharedChat(t: T) {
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
      contentId: await createDocumentBody(ctx, `# Unit\n\n![Nameplate](${photo.url})\n\n![Sketch](${made.url})`),
    });
    const htmlId = await ctx.db.insert("htmlArtifacts", {
      ...file,
      kind: "inline",
      title: "Unit board",
      contentId: await createHtmlBody(ctx, `<img src="${photo.url}"><img src="${made.url}">`),
    });
    const row = { threadId, userId: "gus" };
    const shows = `It is a Model 5:\n\n![plate-roof.jpg](${photo.url})\n\n![Sketch](${made.url})`;
    await ctx.db.insert("messages", {
      ...row,
      role: "user",
      content: "What does @plate-roof.jpg say?",
      typed: true,
      attachments: [{ id: "att_1", name: "plate-roof.jpg", size: 9, type: "image/jpeg", storageId: photo.storageId }],
      createdAt: 1,
      updatedAt: 1,
    });
    await ctx.db.insert("messages", {
      ...row,
      role: "assistant",
      content: `${shows}\n\nThe cards above have the rest.`,
      status: "complete",
      phases: [
        { kind: "document", documentId, op: "create", contentOffset: shows.length },
        { kind: "html", htmlId, op: "create", contentOffset: shows.length },
        { kind: "chart", chart: CHART, contentOffset: shows.length },
        { kind: "weather", place: "Hayward", contentOffset: "It is a Model 5:".length },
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
const words = (messages: Pick<Doc<"messages">, "content">[]) => messages.map(({ content }) => content);

describe("a photo its owner sent", () => {
  test("stays out of the share page, and the rest shows", async () => {
    const t = setup();
    const { shareId, photo, made } = await sharedChat(t);
    const page = (await t.query(api.threads.getSharedThread, { shareId, sandboxedPreview: true }))!;

    expect(words(page.messages)).toEqual([
      "What does @photo say?",
      `${shown(made)}\n\nThe cards above have the rest.`,
    ]);
    const reply = page.messages[1]!;
    expect(beforeCards(reply, [...reply.artifacts, ...reply.charts])).toEqual([shown(made), shown(made), shown(made)]);
    expect(beforeCards(reply, reply.leftOut)).toEqual(["It is a Model 5:"]);
    const [document] = Object.values(page.documents);
    expect(document!.content).toBe(`# Unit\n\n*Photo. Hidden in shared chats.*\n\n![Sketch](${made})`);
    const [visual] = Object.values(page.visualizations);
    expect(visual!.content).toMatch(/^<img src="data:image\/svg\+xml,[^"]+"><img src="/);
    expect(visual!.content).toContain(made);
    expect(JSON.stringify(page)).not.toContain(photo);
    expect(JSON.stringify(page)).not.toContain("plate-roof");
  });

  test("stays out of a continued chat and its files", async () => {
    const t = setup();
    const { shareId, photo, made } = await sharedChat(t);
    const { threadId } = await t.withIdentity(as("ann")).mutation(api.threads.forkSharedThread, { shareId });
    const { shareId: again } = await t.withIdentity(as("ann")).mutation(api.threads.shareThread, { threadId });

    const [question, reply] = await rows(t, threadId as Id<"threads">);
    expect(question!.content).toBe("What does @photo say?");
    expect(beforeCards(reply!, reply!.phases!)).toEqual([shown(made), shown(made), shown(made)]);
    const copy = JSON.stringify(await t.query(api.threads.getSharedThread, { shareId: again, sandboxedPreview: true }));
    expect(copy).toContain(made);
    expect(copy).not.toContain(photo);
    expect(copy).not.toContain("plate-roof");
  });

  test("leaves a document or visual that shows it without a link of its own", async () => {
    const t = setup();
    const { threadId, shareId } = await sharedChat(t);
    const links = async (sandboxedPreview?: boolean) => {
      const { documents, visualizations } = (await t.query(api.threads.getSharedThread, { shareId, sandboxedPreview }))!;
      return [documents, visualizations].map((files) => Object.values(files).map(({ shortId }) => shortId));
    };
    expect(await links(true)).toEqual([[null], [null]]);
    // A tab from before the sandboxed preview only gets visuals with a link.
    expect(await links()).toEqual([[null], []]);

    // Without the photo in the chat, there is nothing to hide.
    const [question] = await rows(t, threadId as Id<"threads">);
    await t.run((ctx) => ctx.db.patch(question!._id, { attachments: undefined }));
    expect(await links(true)).toEqual([[expect.any(String)], [expect.any(String)]]);
  });

  test("still shows in the owner's own chat", async () => {
    const t = setup();
    const { threadId, photo } = await sharedChat(t);
    const [question, reply] = words(await rows(t, threadId as Id<"threads">));
    expect(question).toContain("@plate-roof.jpg");
    expect(reply).toContain(photo);
  });
});

const LINK = "https://files.example/api/storage/1f2e";
const PHOTO: OwnFile = { name: "plate (2).jpg", photo: true, links: [LINK] };
const FILE: OwnFile = { name: "plate", photo: false, links: ["https://files.example/api/storage/9a8b"] };

test.each([
  ["a picture", `See ![plate](${LINK}) here`, "See *Photo. Hidden in shared chats.* here"],
  ["a picture with a title and brackets", `![plate [roof]](${LINK} "Plate")`, "*Photo. Hidden in shared chats.*"],
  ["a link", `[Open it](${LINK})`, "*Photo. Hidden in shared chats.*"],
  ["a picture that is a link", `[![plate](${LINK})](${LINK})`, "*Photo. Hidden in shared chats.*"],
  ["the address by itself", `<${LINK}> or ${LINK}`, "Photo. Hidden in shared chats. or Photo. Hidden in shared chats."],
  ["a file", `[Invoice](${FILE.links[0]})`, "*File. Hidden in shared chats.*"],
  ["another picture", "![Sketch](https://files.example/api/storage/77)", "![Sketch](https://files.example/api/storage/77)"],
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
