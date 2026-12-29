/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { ConvexError } from "convex/values";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { seedBillingWorkspace } from "../../tests/fixtures/autumn";
import { api } from "../_generated/api";
import type { Doc } from "../_generated/dataModel";
import schema from "../schema";

// Why the store turned an install away has to reach the install window.
// Convex sends a ConvexError's data to the app as is, and only "Server
// Error" for any other error, so each refusal must be a ConvexError.

const modules = import.meta.glob("/convex/**/*.ts");
const alice = { subject: "user_alice", issuer: "https://test", tokenIdentifier: "https://test|user_alice" };

// Autumn answers the plan check; no test reaches it.
const plan = vi.hoisted(() => ({ paid: true }));
vi.mock("autumn-js", () => ({
  Autumn: class {
    async check() {
      return { data: { allowed: plan.paid }, error: null };
    }
  },
}));

async function setup() {
  const t = convexTest(schema, modules);
  await t.run((ctx) => seedBillingWorkspace(ctx, alice.subject));
  return t;
}
type T = Awaited<ReturnType<typeof setup>>;

async function addListing(t: T, fields: Partial<Doc<"integrations">> = {}) {
  return await t.run(async (ctx) =>
    ctx.db.insert("integrations", {
      userId: "dev",
      name: "Parts lookup",
      mcpUrl: "https://mcp.parts.test/mcp",
      authMode: "apiKey",
      authFields: [{ key: "X-Api-Key", label: "API key" }],
      enabled: true,
      status: "approved",
      createdAt: 1,
      updatedAt: 1,
      ...fields,
    }),
  );
}

type Listing = Awaited<ReturnType<typeof addListing>>;

/** The refusal as the install window gets it in production. */
async function refusal(t: T, id: Listing, key?: string): Promise<unknown> {
  try {
    await t.withIdentity(alice).action(api.integrationStore.install, {
      id,
      ...(key === undefined ? {} : { secrets: [{ key: "X-Api-Key", value: key }] }),
    });
  } catch (error) {
    return error instanceof ConvexError ? error.data : "Server Error";
  }
  return "no error";
}

async function installs(t: T) {
  return await t.run(async (ctx) => (await ctx.db.query("mcpServers").collect()).length);
}

beforeEach(() => {
  plan.paid = true;
  vi.stubEnv("AUTUMN_SECRET_KEY", "test-only-not-a-key");
  vi.stubEnv("FES_WORKSPACE_BILLING", "on");
  vi.stubEnv("FES_GATE_CONNECTED_APPS", "on");
  vi.stubGlobal("fetch", () => Promise.reject(new Error("no network in tests")));
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

test("without a paid plan", async () => {
  plan.paid = false;
  const t = await setup();
  expect(await refusal(t, await addListing(t), "key")).toBe("Integrations are a paid feature.");
  expect(await installs(t)).toBe(0);
});

test("a listing that was switched off while the window was open", async () => {
  const t = await setup();
  const id = await addListing(t, { enabled: false });
  expect(await refusal(t, id, "key")).toBe("That integration isn't available right now.");
  expect(await installs(t)).toBe(0);
});

test("an integration installed already, say in another tab", async () => {
  const t = await setup();
  const id = await addListing(t, { authMode: "none", authFields: undefined });
  expect(await refusal(t, id)).toBe("no error");
  expect(await refusal(t, id)).toBe("You already have this integration installed.");
  expect(await installs(t)).toBe(1);
});

test("an empty field, named by its label", async () => {
  const t = await setup();
  expect(await refusal(t, await addListing(t), "   ")).toBe('Fill in "API key" first.');
  expect(await installs(t)).toBe(0);
});

test("a value past the limit, named by its label", async () => {
  const t = await setup();
  expect(await refusal(t, await addListing(t), "k".repeat(4097))).toBe('"API key" is too long.');
  expect(await installs(t)).toBe(0);
});
