/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { api, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import schema from "../schema";

/* People can only add an app from the store in the version an admin approved.
   An approval counts for the version the admin opened, and an edit takes the
   app out of the store until an admin has read it. */

const modules = import.meta.glob("/convex/**/*.ts");
const person = (name: string, role?: string) => ({
  subject: name,
  issuer: "https://test",
  tokenIdentifier: `https://test|${name}`,
  ...(role ? { role } : {}),
});
const ada = person("ada", "admin");
const dev = person("dev");
const bob = person("bob");

const FORM = {
  name: "Parts lookup",
  author: "Parts Co",
  description: "Looks up parts.",
  mcpUrl: "https://mcp.parts.test/mcp",
  authMode: "none" as const,
  tools: [{ name: "find_part", description: "Looking for the part", completed: "Found the part" }],
};
const NEW_URL = "https://new.parts.test/mcp";
const NOT_AVAILABLE = { data: "That integration isn't available right now." };

const setup = () => convexTest(schema, modules);
type T = ReturnType<typeof setup>;
type Listing = Id<"integrations">;

beforeEach(() => {
  // An approval schedules a job that picks the app's shelf with a model.
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

/** An app the developer sent in a while ago. */
function sendIn(t: T, status: "pending" | "approved") {
  return t.run((ctx) =>
    ctx.db.insert("integrations", {
      ...FORM,
      userId: "dev",
      enabled: true,
      status,
      createdAt: 1,
      updatedAt: 1,
    }),
  );
}

function edit(t: T, id: Listing) {
  return t.withIdentity(dev).mutation(api.integrations.update, { ...FORM, id, mcpUrl: NEW_URL });
}

/** Opens the request like the console does, and returns the version it shows. */
async function open(t: T, id: Listing) {
  const request = await t.withIdentity(ada).query(api.integrations.getRequest, { id });
  return request!.updatedAt;
}

function approve(t: T, id: Listing, updatedAt: number) {
  return t
    .withIdentity(ada)
    .mutation(api.integrations.reviewRequest, { id, decision: "approve", updatedAt });
}

/** What Bob finds in the store, and on a card a chat showed him before. */
async function shownToBob(t: T, id: Listing) {
  const asBob = t.withIdentity(bob);
  const store = await asBob.query(api.integrationStore.listStore, {});
  const card = await asBob.query(api.integrationStore.listSuggested, { ids: [id] });
  return { store: store.map((app) => app.name), card: card.map((app) => app.name) };
}

/** Adds the app for Bob, and returns the address his chats will use. */
async function add(t: T, id: Listing) {
  const { serverId } = await t
    .withIdentity(bob)
    .mutation(internal.integrationStore.installInternal, { id });
  return (await t.run((ctx) => ctx.db.get(serverId)))?.url;
}

test("an approval counts only for the version the admin opened", async () => {
  const t = setup();
  const id = await sendIn(t, "pending");
  const opened = await open(t, id);
  await edit(t, id);
  await expect(approve(t, id, opened)).rejects.toMatchObject({
    data: "This listing changed after you opened it. Reload the page and read it again, then decide.",
  });
  await expect(add(t, id)).rejects.toMatchObject(NOT_AVAILABLE);

  await approve(t, id, await open(t, id));
  expect(await add(t, id)).toBe(NEW_URL);
});

test("an app nobody has reviewed yet can't be found or added", async () => {
  const t = setup();
  const id = await sendIn(t, "pending");
  expect(await shownToBob(t, id)).toEqual({ store: [], card: [] });
  await expect(add(t, id)).rejects.toMatchObject(NOT_AVAILABLE);
});

test("an edit takes an app out of the store until an admin has read it", async () => {
  const t = setup();
  const id = await sendIn(t, "approved");
  expect(await shownToBob(t, id)).toEqual({ store: [FORM.name], card: [FORM.name] });

  await edit(t, id);
  expect(await shownToBob(t, id)).toEqual({ store: [], card: [] });
  await expect(add(t, id)).rejects.toMatchObject(NOT_AVAILABLE);

  await approve(t, id, await open(t, id));
  expect(await shownToBob(t, id)).toEqual({ store: [FORM.name], card: [FORM.name] });
});
