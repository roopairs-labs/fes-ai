/// <reference types="vite/client" />
import streaming from "@convex-dev/persistent-text-streaming/test";
import { convexTest } from "convex-test";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { api } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { EDIT_TOO_LONG_ERROR, MAX_MESSAGE_BYTES, messageRowBytes } from "../messageLimits";
import schema from "../schema";

/* An edited message is tagged with the apps and skills its new words name.
   The tab works them out, and the server checks them as it does for a send. */

const modules = import.meta.glob("/convex/**/*.ts");
const ISSUER = "https://test.fes.ai";
const as = (subject: string) => ({ subject, issuer: ISSUER, tokenIdentifier: `${ISSUER}|${subject}` });
const NOW = { createdAt: 1, updatedAt: 1 };

beforeEach(() => void vi.stubEnv("FES_ACCESS_MODE", "public"));
afterEach(() => void vi.unstubAllEnvs());

/** Ann's chat, whose one message is tagged with Tracker and Tables. */
async function setup() {
  const t = convexTest(schema, modules);
  streaming.register(t);
  const app = (name: string, userId = "ann", enabled = true) =>
    t.run(async (ctx) => {
      const serverId = await ctx.db.insert("mcpServers", { userId, name, url: "https://apps.test/mcp", enabled, ...NOW });
      return { serverId, name };
    });
  const skill = (name: string) =>
    t.run(async (ctx) => {
      const listing = { userId: "gus", name, instructions: name, enabled: true, status: "approved" as const, ...NOW };
      const skillId = await ctx.db.insert("skills", listing);
      return { installId: await ctx.db.insert("skillInstalls", { userId: "ann", skillId, enabled: true, ...NOW }), name };
    });
  const tags = { integrations: [await app("Tracker")], skills: [await skill("Tables")] };
  const { threadId, messageId } = await t.run(async (ctx) => {
    const threadId = await ctx.db.insert("threads", { userId: "ann", title: "Due", titleStatus: "ready", ...NOW });
    const content = "@Tracker @Tables what is due";
    return { threadId, messageId: await ctx.db.insert("messages", { threadId, userId: "ann", role: "user", content, ...tags, ...NOW }) };
  });
  type Tags = { integrations?: { serverId: Id<"mcpServers">; name: string }[]; skills?: { installId: Id<"skillInstalls">; name: string }[] };
  const edit = (content: string, edited: Tags = {}) =>
    t.withIdentity(as("ann")).mutation(api.messages.updateUserMessage, { threadId, messageId, content, ...edited });
  const saved = async () => (await t.run((ctx) => ctx.db.get(messageId)))!;
  return { app, skill, tags, edit, saved };
}

test("the new tags take the place of the old ones", async () => {
  const { app, skill, edit, saved } = await setup();
  const edited = { integrations: [await app("Payroll")], skills: [await skill("Letters")] };
  await edit("@Payroll @Letters who is paid", edited);
  expect(await saved()).toMatchObject({ content: "@Payroll @Letters who is paid", ...edited });
});

test("a message with no tags left has none saved", async () => {
  const { edit, saved } = await setup();
  await edit("what is due", { integrations: [], skills: [] });
  expect(await saved()).not.toHaveProperty("integrations");
  expect(await saved()).not.toHaveProperty("skills");
});

test("tags the tab says nothing about stay, each kind on its own", async () => {
  const { tags, edit, saved } = await setup();
  await edit("@Tracker @Tables what is due today");
  expect(await saved()).toMatchObject({ content: "@Tracker @Tables what is due today", ...tags });
  await edit("@Tables what is due today", { integrations: [] });
  expect(await saved()).not.toHaveProperty("integrations");
  expect(await saved()).toMatchObject({ skills: tags.skills });
});

test("an app of someone else's, or one that's paused, isn't tagged, and a name is the saved one", async () => {
  const { app, edit, saved } = await setup();
  const { serverId } = await app("Payroll");
  const integrations = [await app("Gus's books", "gus"), await app("Paused", "ann", false), { serverId, name: "Made up" }];
  await edit("@Payroll who is paid", { integrations });
  expect((await saved()).integrations).toEqual([{ serverId, name: "Payroll" }]);
});

test("the tags count towards the size a message may have", async () => {
  const { app, tags, edit, saved } = await setup();
  const integrations = [...tags.integrations, await app("Payroll")];
  const room = MAX_MESSAGE_BYTES - messageRowBytes({ ...(await saved()), content: "" });
  const longest = "a".repeat(room);
  await expect(edit(longest, { integrations })).rejects.toThrow(EDIT_TOO_LONG_ERROR);
  expect((await saved()).content).toBe("@Tracker @Tables what is due");
  await edit(longest, tags);
  expect((await saved()).content).toBe(longest);
});
