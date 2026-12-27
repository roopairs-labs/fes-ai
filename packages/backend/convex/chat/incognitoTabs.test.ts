/// <reference types="vite/client" />
import streaming from "@convex-dev/persistent-text-streaming/test";
import { convexTest } from "convex-test";
import { expect, test } from "vitest";

import { api } from "../_generated/api";
import schema from "../schema";

const modules = import.meta.glob("/convex/**/*.ts");
const ISSUER = "https://test.fes.ai";
const as = (subject: string) => ({ subject, issuer: ISSUER, tokenIdentifier: `${ISSUER}|${subject}` });

function setup() {
  const t = convexTest(schema, modules);
  streaming.register(t);
  return t;
}
type T = ReturnType<typeof setup>;

const incognitoChat = (t: T, userId: string) =>
  t.run((ctx) =>
    ctx.db.insert("threads", { userId, title: "Walk-in cooler", incognito: true, createdAt: 1, updatedAt: 1 }),
  );
const titlesLeft = (t: T) => t.run(async (ctx) => (await ctx.db.query("threads").collect()).map((thread) => thread._id));

test("a sweep leaves the chats that are open in other tabs", async () => {
  const t = setup();
  const [open, abandoned] = [await incognitoChat(t, "ann"), await incognitoChat(t, "ann")];

  const { purged } = await t.withIdentity(as("ann")).mutation(api.threads.purgeIncognito, { keep: [open] });

  expect(purged).toBe(1);
  expect(await titlesLeft(t)).toEqual([open]);
  expect(abandoned).not.toBe(open);
});

test("a sweep from an older tab still clears every incognito chat", async () => {
  const t = setup();
  await incognitoChat(t, "ann");
  const someoneElses = await incognitoChat(t, "bob");

  await t.withIdentity(as("ann")).mutation(api.threads.purgeIncognito, {});

  expect(await titlesLeft(t)).toEqual([someoneElses]);
});
