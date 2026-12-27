import { readdirSync, statSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
const CONVEX = "/workspace/fes-ai/packages/backend/convex";
function files(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (name === "_generated" || name === "node_modules") continue;
    if (statSync(path).isDirectory()) out.push(...files(path));
    else if (name.endsWith(".ts") && !name.endsWith(".test.ts") && !name.endsWith(".d.ts") && !name.endsWith(".config.ts")) out.push(path);
  }
  return out;
}
const rows: any[] = [];
for (const file of files(CONVEX)) {
  const rel = relative(CONVEX, file).replace(/\.ts$/, "");
  const mod = await import(file);
  for (const [name, fn] of Object.entries(mod) as any) {
    if (!fn || (typeof fn !== "object" && typeof fn !== "function")) continue;
    if (!(fn.isQuery || fn.isMutation || fn.isAction || fn.isHttp)) continue;
    const kind = fn.isQuery ? "query" : fn.isMutation ? "mutation" : fn.isAction ? "action" : "http";
    const vis = fn.isHttp ? "http" : fn.isPublic ? "public" : fn.isInternal ? "internal" : "?";
    let args: any = null;
    try { args = fn.exportArgs ? JSON.parse(fn.exportArgs()) : null; } catch (e) { args = String(e); }
    const ids: string[] = [];
    const walk = (node: any, path: string) => {
      if (!node || typeof node !== "object") return;
      if (node.type === "id") ids.push(`${path}:${node.tableName}`);
      if (node.type === "object") for (const [k, f] of Object.entries(node.value) as any) walk(f.fieldType, path ? `${path}.${k}` : k);
      if (node.type === "array") walk(node.value, `${path}[]`);
      if (node.type === "union") node.value.forEach((x: any) => walk(x, path));
      if (node.type === "record") { walk(node.keys, `${path}{k}`); walk(node.values?.fieldType ?? node.values, `${path}{v}`); }
    };
    walk(args, "");
    const argNames = args?.type === "object" ? Object.entries(args.value).map(([k, f]: any) => (f.optional ? `${k}?` : k)) : [args?.type];
    rows.push({ key: `${rel}:${name}`, vis, kind, args: argNames, ids: [...new Set(ids)] });
  }
}
rows.sort((a, b) => (a.vis + a.key).localeCompare(b.vis + b.key));
writeFileSync(process.env.HOME + "/.capy/work/inventory.json", JSON.stringify(rows, null, 1));
const count: Record<string, number> = {};
for (const r of rows) count[`${r.vis}/${r.kind}`] = (count[`${r.vis}/${r.kind}`] ?? 0) + 1;
console.log(count, rows.length);
for (const r of rows) if (r.vis !== "internal") console.log(`${r.vis[0]} ${r.kind.padEnd(8)} ${r.key}(${r.args.join(", ")}) ${r.ids.length ? "IDS " + r.ids.join(", ") : ""}`);
