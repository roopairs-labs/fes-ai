/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { makeFunctionReference } from "convex/server";
import type { ValidatorJSON, Value } from "convex/values";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import schema from "../schema";
import { turnedOffText } from "../workspaceModules";
import { ALL_MODULES, MODULE_KEYS, type ModuleKey } from "./registry";

/* Every public function that can reach a module's records must refuse a
   member whose module is off. Nothing here lists those functions: the files
   are found by the table they name, the functions by what the files export,
   and the arguments by each function's own validator. A new function that
   forgets requireModule fails here, and so does a way for another file to
   reach the records, because this test can't see whether that file checks.

   It misses a file that never names the table, such as one that loads an
   order by an id kept on another row. A file that names both tables has to
   check both modules, so keep a function that needs both in its own file. */

const TABLE: Record<ModuleKey, string> = {
  integrations: "mcpServers",
  agents: "agents",
  orders: "purchaseOrders",
  requests: "serviceRequests",
};

const REFUSAL: Record<ModuleKey, string> = {
  integrations: turnedOffText("integrations"),
  agents: turnedOffText("agents"),
  orders: "MODULE_DISABLED",
  requests: "MODULE_DISABLED",
};

/** Owners and admins always have every module, so a function only they may
 *  call refuses a member by role instead. */
const REFUSED_BY_ROLE = new Set(["procurement:reconcile", "procurement:correct", "procurement:setOutcome"]);

/** These answer while their module is off. */
const ANSWERS_WHILE_OFF = new Set([
  // As if there were no agents, because a chat carries on without one.
  // agents.test.ts checks what each of them says.
  "agents:getAgent",
  "agents:listAgents",
  "agents:requireAgentBinding",
  "agents:requireAgentForUser",
  "agents:resolveAgentBinding",
  "agents:resolveAgentForUser",
  "agents:threadAgent",
  // People still see what they connected and can disconnect it, and a sign-in
  // they had open can finish. integrations.test.ts checks them.
  "connectors/finish:finishConnection",
  "connectors/flow:completeVerifiedAuth",
  "connectors/flow:disconnect",
  "connectors/overview:dismissRevocation",
  "connectors/overview:overview",
  "connectors/overview:searchCatalog",
  "integrationStore:listInstalled",
  "integrationStore:listStore",
  "integrationStore:listSuggested",
  "mcpOAuthFlow:disconnectOAuth",
  "mcpOAuthFlow:finishOAuth",
  "mcpServers:listServers",
  "mcpServers:removeServer",
  // Nothing goes to an app, and the answer says so. integrations.test.ts too.
  "agentApprovals:decideApproval",
  "artifactData:runBinding",
  "artifactData:runChartBinding",
]);

const modules = import.meta.glob("/convex/**/*.ts");
const sources = import.meta.glob<string>(["/convex/**/*.ts", "!/convex/**/*.test.ts", "!/convex/_generated/**"], {
  query: "?raw",
  import: "default",
  eager: true,
});

type T = ReturnType<typeof convexTest>;
type Rows = Record<string, string>;
type Registered = {
  isPublic?: boolean;
  isHttp?: boolean;
  isInternal?: boolean;
  isQuery?: boolean;
  isMutation?: boolean;
  exportArgs?: () => string;
};

/** An HTTP route, an internal function or a helper that takes ctx or db. */
function calledFromElsewhere(fn: Registered | undefined): boolean {
  if (!fn || fn.isPublic) return false;
  return Boolean(fn.isHttp || fn.isInternal) || (typeof fn === "function" && /^[^(]*\([^)]*\b(?:ctx|db)\b/.test(String(fn)));
}

async function waysIn(table: string): Promise<[name: string, fn: Registered][]> {
  const names = new RegExp(`["'\`]${table}["'\`]`);
  const paths = Object.keys(sources).filter((path) => names.test(sources[path]!));
  const found = await Promise.all(
    paths.map(async (path) => {
      const file = path.slice("/convex/".length, -".ts".length);
      const exported = Object.entries((await modules[path]!()) as Record<string, Registered | undefined>);
      return exported
        .filter(([, fn]) => fn?.isPublic || calledFromElsewhere(fn))
        .map(([name, fn]): [string, Registered] => [`${file}:${name}`, fn!]);
    }),
  );
  return found.flat();
}

/** The smallest arguments a validator accepts. Every string is the caller's
 *  own user id, so an "is this still you" check passes and the module check
 *  is the one that answers. */
function sample(type: ValidatorJSON, rows: Rows): Value {
  switch (type.type) {
    case "object": {
      const required = Object.entries(type.value).filter(([, field]) => !field.optional);
      return Object.fromEntries(required.map(([name, field]) => [name, sample(field.fieldType, rows)]));
    }
    case "union":
      return sample(type.value[0]!, rows);
    case "literal":
      return type.value as Value;
    case "id":
      if (!rows[type.tableName]) throw new Error(`Add a ${type.tableName} row to seed().`);
      return rows[type.tableName]!;
    case "string":
      return "alice";
    case "number":
      return 1;
    case "boolean":
      return true;
    case "array":
      return [];
    case "null":
      return null;
    default:
      throw new Error(`Teach sample() to build a ${type.type}.`);
  }
}

/** What the caller got back: an error code, or why there was none. */
async function answer(client: ReturnType<T["withIdentity"]>, name: string, fn: Registered, rows: Rows): Promise<string> {
  try {
    if (calledFromElsewhere(fn)) return "needs its own test, through whatever calls it";
    const args = sample(JSON.parse(fn.exportArgs!()) as ValidatorJSON, rows) as Record<string, Value>;
    if (fn.isQuery) await client.query(makeFunctionReference<"query">(name), args);
    else if (fn.isMutation) await client.mutation(makeFunctionReference<"mutation">(name), args);
    else await client.action(makeFunctionReference<"action">(name), args);
    return "not refused";
  } catch (error) {
    const { data, message } = error as Error & { data?: string | { code?: string } };
    return (typeof data === "string" ? data : data?.code) ?? message;
  }
}

/** Alice, a member with one module off, owns one row of everything. */
async function seed(t: T, off: ModuleKey): Promise<Rows> {
  const now = Date.now();
  return await t.run(async (ctx) => {
    const workspaces = await ctx.db.insert("workspaces", { name: "Acme", ownerUserId: "owner", createdAt: now });
    await ctx.db.insert("memberships", {
      workspaceId: workspaces, userId: "alice", email: "alice@example.com", role: "member",
      status: "active", createdAt: now, updatedAt: now,
    });
    await ctx.db.insert("workspaceModules", {
      workspaceId: workspaces, userId: "alice", ...ALL_MODULES, [off]: false, updatedBy: "owner", updatedAt: now,
    });
    const threads = await ctx.db.insert("threads", { userId: "alice", title: "Cooler", createdAt: now, updatedAt: now });
    const agents = await ctx.db.insert("agents", {
      userId: "alice", version: 1, name: "Walk-in Watch", instructions: "Help with walk-in coolers.",
      tools: { builtin: [], integrations: [] }, skills: [], permissions: { mode: "read_only" }, trigger: { kind: "chat" },
      createdAt: now, updatedAt: now,
    });
    const purchaseOrders = await ctx.db.insert("purchaseOrders", {
      workspaceId: workspaces, requestKey: "order-key", url: "https://www.homedepot.com/p/battery/123456789",
      title: "Battery", quantity: 1, maxCents: 5000, shipTo: "Warehouse", requestedBy: "alice",
      requesterName: "Alice", status: "requested", history: [],
    });
    const serviceRequests = await ctx.db.insert("serviceRequests", {
      workspaceId: workspaces, createdBy: "alice", company: { name: "Bay Cold Service", source: "fes" },
      equipment: "Walk-in cooler", problem: "Box is at 48F.", urgency: "today", zip: "94122",
      contactName: "Jo Manager", contactPhone: "415-555-0199", status: "submitted", statusHistory: [],
      createdAt: now, updatedAt: now,
    });
    const integrations = await ctx.db.insert("integrations", {
      userId: "dev", name: "Parts lookup", mcpUrl: "https://parts.example.com/mcp", authMode: "none",
      enabled: true, status: "approved", createdAt: now, updatedAt: now,
    });
    const mcpServers = await ctx.db.insert("mcpServers", {
      userId: "alice", name: "Work Orders", url: "https://orders.example.com/mcp", enabled: true,
      createdAt: now, updatedAt: now,
    });
    return { workspaces, threads, agents, purchaseOrders, serviceRequests, integrations, mcpServers };
  });
}

beforeEach(() => vi.stubEnv("FES_ACCESS_MODE", "public"));
afterEach(() => vi.unstubAllEnvs());

test.each(MODULE_KEYS)(
  "a member with %s off is refused by every public function that can reach its records",
  async (module) => {
    const t = convexTest(schema, modules);
    const rows = await seed(t, module);
    const alice = t.withIdentity({ subject: "alice", issuer: "https://test.fes.ai", tokenIdentifier: "https://test.fes.ai|alice" });
    // Webhooks, clean-up and replies keep reaching connections while the switch
    // is off, so for Integrations only what a person can call counts.
    const functions = (await waysIn(TABLE[module])).filter(
      ([name, fn]) => !ANSWERS_WHILE_OFF.has(name) && (module !== "integrations" || fn.isPublic),
    );
    expect(functions.length).toBeGreaterThan(0);

    const answers: Record<string, string> = {};
    for (const [name, fn] of functions) answers[name] = await answer(alice, name, fn, rows);
    expect(answers).toEqual(
      Object.fromEntries(functions.map(([name]) => [name, REFUSED_BY_ROLE.has(name) ? "FORBIDDEN" : REFUSAL[module]])),
    );
  },
);
