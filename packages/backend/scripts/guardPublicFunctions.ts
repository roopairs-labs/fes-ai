#!/usr/bin/env bun
/* Rewrites convex/ so every public function goes through the membership
   gate. For each module outside convex/membership and convex/_generated:
   - imports of query / mutation / action / httpAction (from _generated/server)
     and queryGeneric / mutationGeneric / actionGeneric (from convex/server)
     move to the guarded builders in membership/guard.ts;
   - exports named in membership/publicAllowlist.ts keep the raw builder,
     imported as publicQuery, publicHttpAction and so on.
   Idempotent. Fails loudly on any builder use it does not understand.
   Run: bun scripts/guardPublicFunctions.ts [--check] */

import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";

import { PUBLIC_ALLOWLIST } from "../convex/membership/publicAllowlist";

const ROOT = join(import.meta.dir, "..", "convex");
const CHECK = process.argv.includes("--check");

const SERVER_BUILDERS = ["query", "mutation", "action", "httpAction"] as const;
const GENERIC_BUILDERS = ["queryGeneric", "mutationGeneric", "actionGeneric"] as const;
const ALL = [...SERVER_BUILDERS, ...GENERIC_BUILDERS] as string[];

const publicAlias = (name: string) => `public${name[0]!.toUpperCase()}${name.slice(1)}`;

function files(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (name === "_generated" || name === "membership" || name === "node_modules") continue;
    if (statSync(path).isDirectory()) out.push(...files(path));
    else if (name.endsWith(".ts") && !name.endsWith(".test.ts") && !name.endsWith(".d.ts")) out.push(path);
  }
  return out;
}

type ImportStmt = { full: string; names: string[]; source: string; eol: string };

function parseImports(src: string): ImportStmt[] {
  const re = /import\s*\{([^}]*)\}\s*from\s*"([^"]+)";(\r?\n)?/g;
  const out: ImportStmt[] = [];
  for (const m of src.matchAll(re)) {
    out.push({
      full: m[0],
      names: m[1]!.split(",").map((n) => n.trim()).filter(Boolean),
      source: m[2]!,
      eol: m[3] ?? (m[0].includes("\r\n") ? "\r\n" : "\n"),
    });
  }
  return out;
}

function renderImport(names: string[], source: string, eol = "\n"): string {
  if (names.length === 0) return "";
  const one = `import { ${names.join(", ")} } from "${source}";`;
  if (one.length <= 80) return one + eol;
  return `import {${eol}${names.map((n) => `  ${n},`).join(eol)}${eol}} from "${source}";${eol}`;
}

const failures: string[] = [];
let changed = 0;

for (const file of files(ROOT)) {
  let src = readFileSync(file, "utf8");
  const rel = relative(ROOT, file).replace(/\\/g, "/");
  const moduleName = rel.replace(/\.ts$/, "");
  const depth = rel.split("/").length - 1;
  const up = depth === 0 ? "./" : "../".repeat(depth);
  const serverSource = `${up}_generated/server`;
  const guardSource = `${up}membership/guard`;

  const imports = parseImports(src);
  const serverStmts = imports.filter((i) => i.source === serverSource);
  const convexStmts = imports.filter((i) => i.source === "convex/server");
  const fromServer = serverStmts[0];
  const fromGuard = imports.find((i) => i.source === guardSource);

  // Builder names currently in scope, raw or already guarded.
  const raw = new Set<string>();
  for (const stmt of [...serverStmts, ...convexStmts]) {
    for (const n of stmt?.names ?? []) if (ALL.includes(n)) raw.add(n);
    for (const n of stmt?.names ?? []) {
      const m = n.match(/^(\w+) as (public\w+)$/);
      if (m && ALL.includes(m[1]!)) raw.add(m[1]!);
    }
  }
  const guardedAlready = new Set((fromGuard?.names ?? []).filter((n) => ALL.includes(n)));
  if (raw.size === 0 && guardedAlready.size === 0) continue;

  // Every export built by a builder (raw, aliased public, or guarded).
  const exportRe = /export const (\w+) = (\w+)\(/g;
  const used = new Map<string, { guarded: boolean }>();
  let next = src;
  for (const m of src.matchAll(exportRe)) {
    const [whole, name, builder] = m as unknown as [string, string, string];
    const base = ALL.includes(builder)
      ? builder
      : ALL.find((b) => publicAlias(b) === builder);
    if (!base) continue;
    const key = `${moduleName}:${name}`;
    const allow = key in PUBLIC_ALLOWLIST;
    used.set(base, { guarded: (used.get(base)?.guarded ?? false) || !allow });
    const target = allow ? publicAlias(base) : base;
    if (builder !== target) {
      next = next.replace(whole, `export const ${name} = ${target}(`);
    }
    used.set(`${base}:public`, { guarded: allow || used.has(`${base}:public`) });
  }
  src = next;

  // Any other bare call of a builder is a pattern this script can't classify.
  for (const b of ALL) {
    const bare = new RegExp(`(?<![\\w.])${b}\\(`, "g");
    const exportsOnly = new RegExp(`export const \\w+ = ${b}\\(`, "g");
    const total = (src.match(bare) ?? []).length;
    const ok = (src.match(exportsOnly) ?? []).length;
    if (total !== ok) failures.push(`${rel}: ${b}( used outside "export const X = ${b}(".`);
  }

  const needGuarded = ALL.filter((b) => used.get(b)?.guarded && /= \w+\(/.test(src) && new RegExp(`= ${b}\\(`).test(src));
  const needPublic = ALL.filter((b) => new RegExp(`= ${publicAlias(b)}\\(`).test(src));

  const rewrite = (stmts: ImportStmt[], builders: readonly string[], source: string) => {
    stmts.forEach((stmt, index) => {
      const keep = stmt.names.filter((n) => {
        const base = n.replace(/ as public\w+$/, "");
        return !builders.includes(base);
      });
      const add =
        index === 0
          ? builders.filter((b) => needPublic.includes(b)).map((b) => `${b} as ${publicAlias(b)}`)
          : [];
      const rendered = renderImport([...add, ...keep], source, stmt.eol);
      src = src.replace(stmt.full, () => rendered);
    });
  };
  rewrite(serverStmts, SERVER_BUILDERS, serverSource);
  rewrite(convexStmts, GENERIC_BUILDERS, "convex/server");

  if (needPublic.some((b) => (SERVER_BUILDERS as readonly string[]).includes(b)) && !fromServer) {
    failures.push(`${rel}: needs a public server builder but has no _generated/server import.`);
  }

  const guardNames = [
    ...new Set([
      ...(fromGuard?.names ?? []).filter((n) => !ALL.includes(n)),
      ...needGuarded,
    ]),
  ].sort((a, b) => a.localeCompare(b));
  if (fromGuard) {
    const rendered = renderImport(guardNames, guardSource, fromGuard.eol);
    src = src.replace(fromGuard.full, () => rendered);
  } else if (guardNames.length) {
    // Place after the last import statement.
    const last = parseImports(src).at(-1);
    const rendered = renderImport(guardNames, guardSource, last?.eol ?? "\n");
    if (last) src = src.replace(last.full, () => last.full + rendered);
    else src = rendered + src;
  }

  if (src !== readFileSync(file, "utf8")) {
    changed++;
    if (!CHECK) writeFileSync(file, src);
    console.log(`${CHECK ? "would change" : "changed"} ${rel}`);
  }
}

if (failures.length) {
  console.error(failures.join("\n"));
  process.exit(1);
}
console.log(`${changed} file(s) ${CHECK ? "need changes" : "changed"}.`);
if (CHECK && changed) process.exit(1);
