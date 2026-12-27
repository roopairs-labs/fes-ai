import { convexTest } from "convex-test";
import { expect, test } from "bun:test";
import { readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";

import { api } from "../../convex/_generated/api";
import schema from "../../convex/schema";

const CONVEX = join(import.meta.dir, "..", "..", "convex");

function files(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (name === "node_modules") continue;
    if (statSync(path).isDirectory()) out.push(...files(path));
    else if (/\.(ts|js)$/.test(name) && !name.endsWith(".test.ts") && !name.endsWith(".d.ts")) out.push(path);
  }
  return out;
}

const modules = Object.fromEntries(
  files(CONVEX).map((path) => [`/convex/${relative(CONVEX, path)}`, () => import(path)]),
);

test("convex-test runs under bun", async () => {
  process.env.FES_ACCESS_MODE = "invite_only";
  const t = convexTest(schema, modules);
  const id = await t.run(async (ctx) => {
    const ws = await ctx.db.insert("workspaces", { name: "A", ownerUserId: "ann", createdAt: 1, kind: "company" });
    await ctx.db.insert("memberships", { workspaceId: ws, userId: "ann", email: "ann@a.test", role: "owner", status: "active", createdAt: 1, updatedAt: 1 });
    return ws;
  });
  const ann = t.withIdentity({ subject: "ann", issuer: "https://x.test" });
  const list = await ann.query(api.membership.members.list, {});
  expect(list).toHaveLength(1);
  expect(id).toBeTruthy();
  const me = await ann.query(api.membership.access.me, {});
  console.log(me);
});
