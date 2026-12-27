/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { ConvexError } from "convex/values";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { api, internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import schema from "../schema";

// Console > Extensions: an admin adds Composio apps to the store, puts them
// live and takes them off again. An app is a listing here plus a sign-in
// setup and a server at Composio. `fetch` is a fake Composio that remembers
// what it holds.

const modules = import.meta.glob("/convex/**/*.ts");
const person = (name: string, role?: string) => ({
  subject: name,
  issuer: "https://test",
  tokenIdentifier: `https://test|${name}`,
  ...(role ? { role } : {}),
});
const ada = person("ada", "admin");
const ben = person("ben", "admin");
const bob = person("bob");

const UNREACHABLE = "Couldn't reach Composio. Try again in a moment.";
const ALREADY_ADDED = "That toolkit is already in the store.";
const TOOLS = [
  { slug: "GMAIL_FETCH_EMAILS", name: "Fetch emails" },
  { slug: "GMAIL_REMOVE_LABEL", name: "Remove label" },
];

/** What Composio holds: id -> name. */
let held: Map<string, string>;
let calls: string[];
/** Answers for the calls that should go wrong, such as "POST /mcp/servers". */
let wrong: Record<string, (body: Json) => Response | undefined | Promise<Response | undefined>>;

type Json = Record<string, unknown>;
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const refuse = (status: number, message: string) => () => json({ error: { message, status } }, status);
const noAnswer = () => Promise.reject(new TypeError("fetch failed"));

async function fakeComposio(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const path = new URL(String(input)).pathname.replace(/^\/api\/v3(\.1)?/, "");
  const call = `${init?.method ?? "GET"} ${path}`;
  const body = init?.body ? (JSON.parse(String(init.body)) as Json) : {};
  calls.push(call);
  const answer = await wrong[call]?.(body);
  if (answer) return answer;

  if (call === "GET /toolkits") return json({ items: [{ slug: "gmail", name: "Gmail" }, { slug: "slack", name: "Slack" }] });
  if (call === "GET /toolkits/gmail") return json({ slug: "gmail", name: "Gmail", meta: { description: "Read and send mail" } });
  if (call === "GET /tools") return json({ items: TOOLS });
  const nth = calls.filter((c) => c === call).length;
  if (call === "POST /auth_configs") {
    held.set(`ac_${nth}`, "");
    return json({ auth_config: { id: `ac_${nth}` } });
  }
  if (call === "POST /mcp/servers") {
    const name = String(body.name);
    if ([...held.values()].includes(name)) return json({ error: { message: `A server named "${name}" already exists` } }, 409);
    held.set(`mcp_${nth}`, name);
    return json({ id: `mcp_${nth}`, mcp_url: `https://backend.composio.dev/v3/mcp/mcp_${nth}/mcp` });
  }
  // Composio creates servers under /mcp/servers and deletes them under /mcp.
  const id = /^DELETE \/(?:mcp|auth_configs)\/([^/]+)$/.exec(call)?.[1];
  if (id && held.delete(id)) return json({ success: true });
  return json({ error: { message: "Not found" } }, 404);
}

const setup = () => convexTest(schema, modules);
type T = ReturnType<typeof setup>;

const add = (t: T, who = ada) => t.withIdentity(who).action(api.composio.addToolkit, { slug: "gmail" });
const remove = (t: T, id: Id<"integrations">, who = ada) => t.withIdentity(who).action(api.composio.removeToolkit, { id });
const putLive = (t: T, id: Id<"integrations">, who = ada) =>
  t.withIdentity(who).mutation(api.integrations.setEnabled, { id, enabled: true });
const listings = (t: T) => t.run((ctx) => ctx.db.query("integrations").collect());
/** Lets everything in the background run, retries included. */
const settle = (t: T) => t.finishAllScheduledFunctions(() => vi.runAllTimers());
/** Lets what is due within this time run. */
async function wait(t: T, minutes: number) {
  vi.advanceTimersByTime(minutes * 60_000);
  await t.finishInProgressScheduledFunctions();
}
const waiting = (t: T) =>
  t.run(async (ctx) => (await ctx.db.system.query("_scheduled_functions").collect()).filter((job) => job.state.kind === "pending").length);
/** What people find in the store. */
const inStore = async (t: T) =>
  (await t.withIdentity(bob).query(api.integrationStore.listStore, {})).map((app) => app.name);

/** What the console can show for a refusal. In production Convex sends it a
 *  ConvexError's data, and only "Server Error" for any other error. */
async function refusal(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error instanceof ConvexError ? error.data : "Server Error";
  }
  return "no error";
}

async function insertListing(t: T, fields: Partial<Doc<"integrations">>) {
  return await t.run((ctx) =>
    ctx.db.insert("integrations", {
      userId: "ada",
      name: "Parts lookup",
      mcpUrl: "https://mcp.parts.test/mcp",
      enabled: true,
      status: "approved",
      createdAt: 1,
      updatedAt: 1,
      ...fields,
    }),
  );
}

beforeEach(() => {
  vi.useFakeTimers();
  held = new Map();
  calls = [];
  wrong = {};
  vi.stubEnv("COMPOSIO_API_KEY", "org-test-key");
  vi.stubGlobal("fetch", vi.fn(fakeComposio));
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("adding an app", () => {
  test("puts it in the store as a draft", async () => {
    const t = setup();
    const { id } = await add(t);
    expect(await listings(t)).toMatchObject([
      {
        _id: id,
        userId: "ada",
        name: "Gmail",
        description: "Read and send mail",
        enabled: false,
        status: "approved",
        mcpUrl: "https://backend.composio.dev/v3/mcp/mcp_1/mcp",
        composio: { slug: "gmail", authConfigId: "ac_1", mcpServerId: "mcp_1" },
        tools: [
          { name: "GMAIL_FETCH_EMAILS", description: "Fetching emails", completed: "Fetched emails" },
          { name: "GMAIL_REMOVE_LABEL", description: "Removing label", completed: "Removed label" },
        ],
      },
    ]);
  });

  test("is for admins only", async () => {
    const t = setup();
    expect(await refusal(add(t, bob))).toBe("Admin access required");
    expect(calls).toEqual([]);
    expect(await listings(t)).toEqual([]);
  });

  test("says when the app is already there", async () => {
    const t = setup();
    await add(t);
    calls = [];
    expect(await refusal(add(t, ben))).toBe(ALREADY_ADDED);
    expect(calls).toEqual([]);
  });

  test("gives way to an admin who added the app in the meantime", async () => {
    const t = setup();
    wrong["POST /mcp/servers"] = async () => {
      wrong = {};
      await add(t, ben);
      held.set("mcp_late", "");
      return json({ id: "mcp_late", mcp_url: "https://backend.composio.dev/v3/mcp/mcp_late/mcp" });
    };
    expect(await refusal(add(t))).toBe(ALREADY_ADDED);
    await settle(t);
    const [kept, ...more] = await listings(t);
    expect(more).toEqual([]);
    expect(kept.userId).toBe("ben");
    expect([...held.keys()].sort()).toEqual([kept.composio!.authConfigId, kept.composio!.mcpServerId].sort());
  });

  test("tells one of two admins who add it at the same moment that it's there", async () => {
    const t = setup();
    const answers = await Promise.all([refusal(add(t)), refusal(add(t, ben))]);
    await settle(t);
    expect(answers.sort()).toEqual(["no error", ALREADY_ADDED].sort());
    const [kept, ...more] = await listings(t);
    expect(more).toEqual([]);
    expect([...held.keys()].sort()).toEqual([kept.composio!.authConfigId, kept.composio!.mcpServerId].sort());
  });

  test("saves nothing for an admin whose access ended while Composio was answering", async () => {
    const t = setup();
    vi.stubEnv("FES_ACCESS_MODE", "invite_only");
    const seat = await t.run(async (ctx) => {
      const workspaceId = await ctx.db.insert("workspaces", { name: "Roopairs", ownerUserId: "ada", createdAt: 1 });
      return await ctx.db.insert("memberships", {
        workspaceId,
        userId: "ada",
        email: "ada@team.test",
        role: "member",
        status: "active",
        createdAt: 1,
        updatedAt: 1,
      });
    });
    wrong["POST /mcp/servers"] = async () => {
      await t.run((ctx) => ctx.db.patch(seat, { status: "removed" }));
      return undefined;
    };
    expect(await refusal(add(t))).toMatchObject({ code: "NOT_A_MEMBER" });
    await settle(t);
    expect(await listings(t)).toEqual([]);
    expect(held).toEqual(new Map());
  });

  test("passes on Composio's reason for a refusal", async () => {
    const t = setup();
    wrong["POST /auth_configs"] = refuse(400, "Managed auth isn't available for gmail");
    expect(await refusal(add(t))).toBe("Composio said no: Managed auth isn't available for gmail");
    expect(await listings(t)).toEqual([]);
  });

  test.each([
    ["doesn't answer", noAnswer],
    ["is down", refuse(503, "upstream connect error or disconnect/reset before headers")],
    ["is busy", refuse(429, "ManagedAppRateLimit_Exceeded")],
  ])("asks to try again when Composio %s", async (_label, answer) => {
    const t = setup();
    wrong["GET /tools"] = answer;
    expect(await refusal(add(t))).toBe(UNREACHABLE);
    expect(await listings(t)).toEqual([]);
  });

  test("leaves nothing at Composio when a later step fails", async () => {
    const t = setup();
    wrong["POST /mcp/servers"] = refuse(400, "Server limit reached");
    expect(await refusal(add(t))).toBe("Composio said no: Server limit reached");
    await settle(t);
    expect(held).toEqual(new Map());
    expect(await listings(t)).toEqual([]);
  });

  test("leaves nothing there either when Composio can't delete it right away", async () => {
    const t = setup();
    wrong["POST /mcp/servers"] = refuse(400, "Server limit reached");
    wrong["DELETE /auth_configs/ac_1"] = noAnswer;
    await refusal(add(t));
    await wait(t, 0);
    expect([...held.keys()]).toEqual(["ac_1"]);
    wrong = {};
    await settle(t);
    expect(held).toEqual(new Map());
  });

  test("leaves out the tools Composio turns down", async () => {
    const t = setup();
    const offered: unknown[] = [];
    wrong["POST /mcp/servers"] = (body) => {
      offered.push(body.allowed_tools);
      return offered.length === 1
        ? json({ message: 'Invalid tools provided for MCP server "whirl gmail": GMAIL_REMOVE_LABEL.' }, 400)
        : undefined;
    };
    await add(t);
    expect(offered).toEqual([["GMAIL_FETCH_EMAILS", "GMAIL_REMOVE_LABEL"], ["GMAIL_FETCH_EMAILS"]]);
    expect((await listings(t))[0].tools?.map((tool) => tool.name)).toEqual(["GMAIL_FETCH_EMAILS"]);
  });

  test("says when Composio isn't set up", async () => {
    vi.stubEnv("COMPOSIO_API_KEY", "");
    expect(await refusal(add(setup()))).toContain("Set the COMPOSIO_API_KEY environment variable");
    expect(calls).toEqual([]);
  });
});

describe("putting an app live", () => {
  const isLive = async (t: T) => (await listings(t))[0].enabled;

  test("works for the admin who added it", async () => {
    const t = setup();
    const { id } = await add(t);
    await putLive(t, id, ada);
    expect(await isLive(t)).toBe(true);
  });

  test.each([
    ["another admin why not", ben, "Only the person who added this can change it."],
    ["anyone else nothing about it", bob, "Integration not found"],
  ])("tells %s", async (_label, who, message) => {
    const t = setup();
    const { id } = await add(t);
    expect(await refusal(putLive(t, id, who))).toBe(message);
    expect(await isLive(t)).toBe(false);
  });
});

describe("removing an app", () => {
  test("takes it out of the store and out of Composio, so it can be added again", async () => {
    const t = setup();
    const { id } = await add(t);
    await remove(t, id, ben);
    expect(await listings(t)).toEqual([]);
    await settle(t);
    expect(held).toEqual(new Map());
    await add(t);
    expect(await listings(t)).toHaveLength(1);
  });

  test("does the same from My Integrations", async () => {
    const t = setup();
    const { id } = await add(t);
    await t.withIdentity(ada).mutation(api.integrations.remove, { id });
    await settle(t);
    expect(held).toEqual(new Map());
    await add(t);
    expect(await listings(t)).toHaveLength(1);
  });

  test("is done already when another admin was first", async () => {
    const t = setup();
    const { id } = await add(t);
    await remove(t, id, ben);
    expect(await refusal(remove(t, id))).toBe("no error");
  });

  test("works when Composio no longer has it", async () => {
    const t = setup();
    const { id } = await add(t);
    held.clear();
    await remove(t, id);
    await wait(t, 0);
    expect(await listings(t)).toEqual([]);
    expect(await waiting(t)).toBe(0);
  });

  test("is for admins only", async () => {
    const t = setup();
    const { id } = await add(t);
    await putLive(t, id);
    expect(await refusal(remove(t, id, bob))).toBe("Admin access required");
    expect(await listings(t)).toMatchObject([{ enabled: true }]);
    expect([...held.keys()]).toEqual(["ac_1", "mcp_1"]);
  });

  test("leaves integrations that aren't from Composio alone", async () => {
    const t = setup();
    const id = await insertListing(t, {});
    expect(await refusal(remove(t, id))).toBe("That listing isn't a Composio extension.");
    expect(await refusal(remove(t, id, bob))).toBe("Admin access required");
    expect(await listings(t)).toMatchObject([{ enabled: true }]);
  });

  test.each(["/mcp/mcp_1", "/auth_configs/ac_1"])(
    "takes it out of the store at once when Composio can't delete %s, and out of Composio later",
    async (path) => {
      const t = setup();
      const { id } = await add(t);
      await putLive(t, id);
      expect(await inStore(t)).toEqual(["Gmail"]);
      wrong[`DELETE ${path}`] = noAnswer;
      await remove(t, id, ben);
      await wait(t, 0);
      expect(await inStore(t)).toEqual([]);
      expect(await listings(t)).toEqual([]);
      expect([...held.keys()]).toContain(path.split("/").at(-1));

      // It can be added again before the old one is gone.
      const { id: again } = await add(t);
      wrong = {};
      await settle(t);
      const [kept] = await listings(t);
      expect(kept._id).toBe(again);
      expect([...held.keys()].sort()).toEqual([kept.composio!.authConfigId, kept.composio!.mcpServerId].sort());
    },
  );

  test("has the next try waiting before it asks Composio, in case this one dies", async () => {
    const t = setup();
    const { id } = await add(t);
    let during = 0;
    wrong["DELETE /mcp/mcp_1"] = async () => {
      during = await waiting(t);
      return undefined;
    };
    await remove(t, id);
    await wait(t, 0);
    expect(during).toBe(1);
    expect(held).toEqual(new Map());
    expect(await waiting(t)).toBe(0);
  });

  test("keeps trying for a day, then says in the log what is left", async () => {
    const t = setup();
    const { id } = await add(t);
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    wrong["DELETE /mcp/mcp_1"] = refuse(503, "upstream connect error");
    const tries = () => calls.filter((call) => call === "DELETE /mcp/mcp_1").length;
    await remove(t, id);
    for (const minutes of [0, 1, 10, 60, 6 * 60]) await wait(t, minutes);
    expect(tries()).toBe(5);
    expect(log).not.toHaveBeenCalled();
    await wait(t, 24 * 60);
    expect(tries()).toBe(6);
    expect(await waiting(t)).toBe(0);
    expect(log).toHaveBeenCalledOnce();
    expect(JSON.stringify(log.mock.calls[0])).toMatch(/mcp_1.*ac_1|ac_1.*mcp_1/);
    log.mockRestore();
  });
});

describe("the two steps that write", () => {
  test("are for admins only", async () => {
    const t = setup();
    const { id } = await add(t);
    const asBob = t.withIdentity(bob);
    expect(await refusal(asBob.mutation(internal.composio.removeListing, { id }))).toBe("Admin access required");
    expect(
      await refusal(
        asBob.mutation(internal.composio.insertListing, {
          slug: "slack",
          name: "Slack",
          mcpUrl: "https://backend.composio.dev/v3/mcp/mcp_9/mcp",
          tools: [],
          authConfigId: "ac_9",
          mcpServerId: "mcp_9",
          noAuth: false,
        }),
      ),
    ).toBe("Admin access required");
    expect(await listings(t)).toHaveLength(1);
  });
});

describe("the apps in the store", () => {
  test("are listed by name for admins, drafts too", async () => {
    const t = setup();
    const composio = { slug: "slack", authConfigId: "ac_9", mcpServerId: "mcp_9" };
    await insertListing(t, { name: "Slack", composio });
    await insertListing(t, { name: "Not from Composio" });
    await insertListing(t, { name: "Waiting for review", status: "pending", composio });
    await add(t);
    expect(await t.withIdentity(ben).query(api.composio.listAdded, {})).toMatchObject([
      { name: "Gmail", slug: "gmail", enabled: false, toolCount: 2 },
      { name: "Slack", slug: "slack", enabled: true, toolCount: 0 },
    ]);
    expect(await t.withIdentity(bob).query(api.composio.listAdded, {})).toEqual([]);
  });

  test("are marked in the catalog", async () => {
    const t = setup();
    await add(t);
    expect(await t.withIdentity(ben).action(api.composio.searchCatalog, {})).toMatchObject([
      { slug: "gmail", added: true },
      { slug: "slack", added: false },
    ]);
  });
});

test("the catalog asks to try again when Composio is down", async () => {
  const t = setup();
  wrong["GET /toolkits"] = refuse(503, "upstream connect error");
  expect(await refusal(t.withIdentity(ada).action(api.composio.searchCatalog, {}))).toBe(UNREACHABLE);
});
