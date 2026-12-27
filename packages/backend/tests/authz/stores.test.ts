import { describe, expect, test } from "bun:test";

import type { Id } from "../../convex/_generated/dataModel";
import { newBackend, useAuthzEnv, type ActorName, type Backend } from "./lib/backend";
import { EMPTY, observe, runCases } from "./lib/cases";
import { seedWorld, type World } from "./lib/world";

/* The integration store and the skill store. Everyone browses the same
   listings and gets the same fields of each: the ones named here, and
   nothing else of the row. The console's list of added extensions is for
   its admins. */

/** Puts the seeded listing in its store, and returns its id. */
async function publish(t: Backend, { rows }: World, table: "integrations" | "skills", fields = {}) {
  const id = rows[table] as Id<typeof table>;
  await t.run((ctx) => ctx.db.patch(id, { status: "approved", enabled: true, ...fields }));
  return id;
}

const BRANDING = ["author", "bannerUrl", "category", "description", "iconSvg", "id", "logoUrl", "name", "verified"];
const INTEGRATION = [
  ...BRANDING,
  "authFields",
  "authInstructions",
  "authMode",
  "composioConnect",
  "installedConnected",
  "installedServerId",
  "tools",
];

type Store = {
  table: "integrations" | "skills";
  args?: (id: string) => Record<string, unknown>;
  callers: readonly ActorName[];
  fields: readonly string[];
};

const STORES: Readonly<Record<string, Store>> = {
  "integrationStore:listStore": { table: "integrations", callers: ["visitor", "member"], fields: INTEGRATION },
  "integrationStore:listSuggested": {
    table: "integrations",
    args: (id) => ({ ids: [id] }),
    callers: ["member"],
    fields: INTEGRATION,
  },
  "skillStore:listStore": { table: "skills", callers: ["visitor", "member"], fields: [...BRANDING, "installed"] },
};

for (const mode of ["invite_only", "public"] as const) {
  describe(`a listing in its store (${mode})`, () => {
    useAuthzEnv(mode);

    for (const [key, { table, args = () => ({}), callers, fields }] of Object.entries(STORES)) {
      test(`${key} gives its public fields`, async () => {
        const t = newBackend();
        const id = await publish(t, await seedWorld(t, { full: true }), table);
        for (const caller of callers) {
          const { value } = await observe(t, caller, key, args(id));
          expect((value as object[]).map((listing) => Object.keys(listing).sort())).toEqual([[...fields].sort()]);
        }
      });
    }
  });
}

runCases("the console's list of added extensions", [
  {
    key: "composio:listAdded",
    args: async (t, world) => {
      const composio = { slug: "books", authConfigId: "auth-1", mcpServerId: "server-1" };
      await publish(t, world, "integrations", { composio });
      return {};
    },
    allowed: ["staff"],
    shows: ["integrations.name"],
    refusal: EMPTY,
  },
]);
