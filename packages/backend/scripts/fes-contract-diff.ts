// Diff the FES output parsers (convex/fes/schemas.ts) against fes-app's
// generated contract. Rerun after fes-app regenerates it. From packages/backend:
//   bun scripts/fes-contract-diff.ts [path/to/fes-mcp-contract.json]
// What it prints today is deliberate leniency: nullable url, optional card
// hours and coverage company, free-text compare fields.
import { z } from "zod";

import { FES_TOOLS } from "../convex/fes/schemas";

const contractPath = process.argv[2] ?? `${import.meta.dir}/../../../docs/fes/fes-mcp-contract.json`;
const contract = await Bun.file(contractPath).json();
const defs = contract.$defs;
const deref = (s: any): any => {
  while (s && s.$ref) s = defs[s.$ref.split("/").pop()];
  return s;
};
const norm = (s: any, root: any): any => {
  if (!s) return s;
  if (s.$ref) {
    const name = s.$ref.split("/").pop();
    return norm((root.$defs ?? root.definitions ?? defs)[name], root);
  }
  return s;
};
// collapse nullable/anyOf to list of variants
const variants = (s: any, root: any): any[] => {
  s = norm(s, root);
  if (!s) return [];
  const alts = s.anyOf ?? s.oneOf;
  if (alts) return alts.flatMap((a: any) => variants(a, root));
  return [s];
};
const typeSig = (s: any, root: any) =>
  variants(s, root)
    .flatMap((v) => (Array.isArray(v.type) ? v.type.map((t: string) => ({ ...v, type: t })) : [v]))
    .map((v) => (v.const !== undefined ? `const:${JSON.stringify(v.const)}` : v.enum ? `enum:${[...v.enum].sort().join("|")}` : Array.isArray(v.type) ? v.type.join("|") : v.type ?? "any"))
    .filter((t, i, all) => all.indexOf(t) === i)
    .sort()
    .join(",");
const out: string[] = [];
const walk = (path: string, c: any, zs: any, croot: any, zroot: any, depth = 0) => {
  if (depth > 8) return;
  const cv = variants(c, croot).filter((v) => v.type !== "null").map((v) => (Array.isArray(v.type) ? { ...v, type: v.type.find((t: string) => t !== "null") } : v));
  const zv = variants(zs, zroot).filter((v) => v.type !== "null").map((v) => (Array.isArray(v.type) ? { ...v, type: v.type.find((t: string) => t !== "null") } : v));
  const cs = typeSig(c, croot), zsig = typeSig(zs, zroot);
  if (cs !== zsig) out.push(`${path}: type contract=${cs} zod=${zsig}`);
  const cObjs = cv.filter((v) => v.type === "object" && v.properties);
  const zObjs = zv.filter((v) => v.type === "object" && v.properties);
  if (cObjs.length === 1 && zObjs.length === 1) {
    const co = cObjs[0], zo = zObjs[0];
    const ck = Object.keys(co.properties), zk = Object.keys(zo.properties);
    for (const k of ck) if (!zk.includes(k)) out.push(`${path}.${k}: MISSING in zod (contract ${typeSig(co.properties[k], croot)}${(co.required ?? []).includes(k) ? ", required" : ""})`);
    for (const k of zk) if (!ck.includes(k)) out.push(`${path}.${k}: EXTRA in zod`);
    for (const k of ck) if (zk.includes(k)) {
      const creq = (co.required ?? []).includes(k), zreq = (zo.required ?? []).includes(k);
      if (creq !== zreq) out.push(`${path}.${k}: required contract=${creq} zod=${zreq}`);
      walk(`${path}.${k}`, co.properties[k], zo.properties[k], croot, zroot, depth + 1);
    }
  } else if (cObjs.length > 1 || zObjs.length > 1) {
    // discriminated unions: match by const discriminator
    for (const co of cObjs) {
      const disc = Object.entries(co.properties).find(([, p]: any) => norm(p, croot)?.const !== undefined);
      if (!disc) continue;
      const [dk, dp]: any = disc;
      const zo = zObjs.find((z) => norm(z.properties[dk], zroot)?.const === norm(dp, croot).const);
      if (!zo) { out.push(`${path}[${dk}=${norm(dp, croot).const}]: MISSING variant in zod`); continue; }
      walk(`${path}[${dk}=${norm(dp, croot).const}]`, co, zo, croot, zroot, depth + 1);
    }
  }
  const cArr = cv.find((v) => v.type === "array"), zArr = zv.find((v) => v.type === "array");
  if (cArr && zArr) walk(`${path}[]`, cArr.items, zArr.items, croot, zroot, depth + 1);
};
for (const [name, t] of Object.entries(FES_TOOLS)) {
  const c = deref(contract.tools[name].output);
  const zj: any = z.toJSONSchema(t.output as any, { io: "output", unrepresentable: "any" });
  walk(name, c, zj, contract, zj);
}
console.log(out.join("\n") || "no differences");
