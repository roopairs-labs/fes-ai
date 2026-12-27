/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";

import { internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import schema from "../schema";

/* What a reply is given to work with, besides the words: the person's apps,
   skills and files, whether it may use memory, and the pictures in the chat. */

const modules = import.meta.glob("/convex/**/*.ts");
const NOW = { createdAt: 1, updatedAt: 1 };

type Role = Doc<"messages">["role"];
type Attachment = NonNullable<Doc<"messages">["attachments"]>[number];

/** One of Ann's chats, and what its next reply is sent. */
async function setup() {
  const t = convexTest(schema, modules);
  const threadId = await t.run((ctx) => ctx.db.insert("threads", { userId: "ann", title: "Walk-in cooler", ...NOW }));
  let clock = 1;
  const say = (role: Role, content: string, extra: Partial<Doc<"messages">> = {}) => {
    clock += 1;
    const row = { threadId, userId: "ann", role, content, createdAt: clock, updatedAt: clock };
    return t.run((ctx) => ctx.db.insert("messages", { ...row, ...extra }));
  };
  const ask = async (question: string, { model, ...extra }: Partial<Doc<"messages">> = {}) => {
    await say("user", question, extra);
    await say("assistant", "", { status: "streaming", streamId: "next", ...(model ? { model } : {}) });
    return await t.query(internal.inference.getRequestForStream, { streamId: "next", userId: "ann" });
  };
  const store = async (name: string, type = "image/png"): Promise<Attachment> => {
    const storageId = await t.run((ctx) => ctx.storage.store(new Blob([name], { type })));
    return { id: name, name, size: name.length, type, storageId };
  };
  const app = (name: string, fields: Partial<Doc<"mcpServers">> = {}) =>
    t.run((ctx) =>
      ctx.db.insert("mcpServers", { userId: "ann", name, url: "https://apps.test/mcp", enabled: true, ...NOW, ...fields }),
    );
  return { t, say, ask, store, app };
}
type World = Awaited<ReturnType<typeof setup>>;

test("a reply gets the apps that are on and signed in, and knows which ones the chat named", async () => {
  const { t, say, ask, app } = await setup();
  const listing = (status: "approved" | "pending", description: string) =>
    t.run((ctx) => ctx.db.insert("integrations", { userId: "gus", name: "Listing", description, enabled: true, status, ...NOW }));
  const orders = await app("Work Orders", { integrationId: await listing("approved", "Opens and closes work orders.") });
  await app("Calendar", { integrationId: await listing("pending", "Not checked by us yet.") });
  await app("Old CRM", { enabled: false });
  await app("Gmail", { composio: { toolkit: "GMAIL", status: "connected" } });
  await app("Slack", { composio: { toolkit: "SLACK", status: "needs_reconnect" } });
  await say("user", "Close order 12.", { integrations: [{ serverId: orders, name: "Work Orders" }] });
  await say("assistant", "Closed.");

  const { mcpServers } = await ask("And order 13?");

  expect(mcpServers.map(({ name, mentioned, description }) => ({ name, mentioned, description }))).toEqual([
    { name: "Work Orders", mentioned: true, description: "Opens and closes work orders." },
    { name: "Calendar", mentioned: false, description: undefined },
    { name: "Gmail", mentioned: false, description: undefined },
  ]);
});

test("an app's key or sign-in goes with it, still encrypted", async () => {
  const { ask, app } = await setup();
  const key = { key: "X-Api-Key", valueCipher: "iv.key" };
  const signIn = { clientId: "fes", tokenEndpoint: "https://apps.test/token", accessTokenCipher: "iv.token", connected: true };
  await app("Parts Catalog", { headers: [key] });
  await app("Work Orders", { authMode: "oauth", oauth: { ...signIn, authorizationEndpoint: "https://apps.test/login" } });

  const { mcpServers } = await ask("Is the gasket in stock?");

  expect(mcpServers).toMatchObject([
    { name: "Parts Catalog", authMode: "headers", headers: [key] },
    { name: "Work Orders", authMode: "oauth", oauth: signIn },
  ]);
});

test("skills arrive by name, and in full once the chat has named one", async () => {
  const { t, say, ask } = await setup();
  const about = (name: string) => ({ name, description: `About ${name}` });
  const skill = (name: string) => ({ ...about(name), instructions: `How to use ${name}`, enabled: true, ...NOW });
  const install = (name: string, enabled = true) =>
    t.run(async (ctx) => {
      const skillId = await ctx.db.insert("skills", { ...skill(name), userId: "gus", status: "approved" });
      return await ctx.db.insert("skillInstalls", { userId: "ann", skillId, enabled, ...NOW });
    });
  await install("Gasket guide");
  await install("Old guide", false);
  const quotes = await install("Quote writer");
  await t.run((ctx) => ctx.db.insert("customSkills", { ...skill("House rules"), userId: "ann" }));
  await say("user", "Quote a new fan.", { skills: [{ installId: quotes, name: "Quote writer" }] });
  await say("assistant", "Here it is.");

  const { installedSkills } = await ask("Make it shorter.");

  expect(installedSkills).toEqual([
    { ...about("Gasket guide"), mentioned: false },
    { ...about("Quote writer"), mentioned: true, instructions: "How to use Quote writer" },
    { ...about("House rules"), mentioned: false },
  ]);
});

test("memory is on until the person switches it off", async () => {
  const memoryFor = async (enabled?: boolean) => {
    const { t, ask } = await setup();
    if (enabled !== undefined) {
      await t.run((ctx) => ctx.db.insert("memorySettings", { userId: "ann", enabled, updatedAt: 1 }));
    }
    return (await ask("We close at five on Fridays.")).memoryEnabled;
  };

  expect([await memoryFor(), await memoryFor(true), await memoryFor(false)]).toEqual([true, true, false]);
});

describe("a scanned PDF", () => {
  /** What a model is given for one, after the question. */
  async function sentTo(model: string) {
    const { ask, store } = await setup();
    const manual = await store("manual.pdf", "application/pdf");
    const { messages } = await ask("What does the manual say?", { model, attachments: [manual] });
    return messages[0]!.content.at(-1);
  }

  test("goes as it is to a model that reads files", async () => {
    expect(await sentTo("Max")).toMatchObject({ type: "file", filename: "manual.pdf" });
  });

  test("is left out, with a note, for one that would refuse it", async () => {
    const note = expect.stringContaining("Attachment omitted: manual.pdf");
    expect(await sentTo("Basic")).toEqual({ type: "text", text: note });
  });
});

describe("pictures", () => {
  /** A chat that began in words, where the model has since drawn two pictures. */
  async function drawnTwice() {
    const world = await setup();
    const [first, second] = [await world.store("walk-in.png"), await world.store("walk-in-shelves.png")];
    await world.say("user", "The walk-in door sticks.");
    await world.say("assistant", "Check the gasket.", { status: "complete" });
    await world.say("user", "Draw the walk-in.");
    await world.say("assistant", "", { model: "Image", status: "complete", attachments: [first] });
    await world.say("user", "Add shelves.");
    await world.say("assistant", "", { model: "Image", status: "complete", attachments: [second] });
    const urlOf = ({ storageId }: Attachment) => world.t.run((ctx) => ctx.storage.getUrl(storageId!));
    return { ...world, second, urlOf };
  }
  type Request = Awaited<ReturnType<World["ask"]>>;
  const shown = ({ messages }: Request) =>
    messages.map(({ content }) =>
      typeof content === "string" ? [] : content.flatMap((part) => (part.type === "image" ? [part.image] : [])),
    );

  test("a text model sees the last one it drew, with the new question", async () => {
    const { ask, second, urlOf } = await drawnTwice();

    const request = await ask("Which wall is the door on?");

    expect(shown(request).flat()).toEqual([await urlOf(second)]);
    expect(shown(request).at(-1)).toHaveLength(1);
  });

  test("the picture model gets the last one to edit, after the person's own in order", async () => {
    const { ask, store, second, urlOf } = await drawnTwice();
    const [door, quote, shelf] = [
      await store("door.png"),
      await store("quote.pdf", "application/pdf"),
      await store("shelf.png"),
    ];

    const request = await ask("Use this door and this shelf.", { model: "Image", attachments: [door, quote, shelf] });

    expect(request.imageRequest).toMatchObject({
      prompt: "Use this door and this shelf.",
      userImages: [{ name: "door.png" }, { name: "shelf.png" }],
      lastGeneratedImage: { name: "walk-in-shelves.png", url: await urlOf(second), storageId: second.storageId },
    });
    expect(shown(request).flat()).toEqual([await urlOf(door), await urlOf(shelf)]);
  });
});
