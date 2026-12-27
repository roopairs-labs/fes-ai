#!/usr/bin/env bun
// Checks docs/fes/cloud/MAP.md against the checkout, so the map cannot go stale quietly.
//   1. Every path it names exists.
//   2. Every branch it names exists on origin, and sits in the right column of the
//      Branches table: ahead of origin/fes/cloud-integration or not.
//   3. The "N of the M fes/* branches" count is true.
// Usage: git fetch origin && bun scripts/check-repo-map.ts [path/to/MAP.md]
// Paths resolve against the repo root, apps/v2, packages/backend/convex and
// packages/backend, in that order.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";

const repo = resolve(import.meta.dir, "..");
const file = resolve(process.argv[2] ?? join(repo, "docs/fes/cloud/MAP.md"));
const roots = ["", "apps/v2", "packages/backend/convex", "packages/backend"];
const integration = "origin/fes/cloud-integration";
const pathLike = /^[~.\w()[\]*/-][\w@()[\].*~/-]*$/;
const hasExtension = /\.[a-z]{2,5}$/;
const branchLike = /^(main|(fes|mac-backup|wip)\/[\w.*/-]+)$/;
const skippedFolders = new Set(["node_modules", ".git", ".next"]);

const git = (...args: string[]) =>
  Bun.spawnSync(["git", "-C", repo, ...args]).stdout.toString().trim();
const branches = git("for-each-ref", "--format=%(refname:short)", "refs/remotes/origin")
  .split("\n")
  .map((ref) => ref.replace(/^origin\//, ""));
const aheadOfIntegration = (branch: string) =>
  Number(git("rev-list", "--count", `${integration}..origin/${branch}`));
const httpRoutes = readFileSync(join(repo, "packages/backend/convex/http.ts"), "utf8");

function globPattern(glob: string): RegExp {
  const source = glob
    .split(/(\*\*\/|\*)/)
    .map((part) => {
      if (part === "**/") return "(?:.*/)?";
      if (part === "*") return "[^/]*";
      return part.replace(/[.+?^${}()|[\]\\]/g, "\\$&");
    })
    .join("");
  return new RegExp(`^${source}$`);
}

function someEntry(folder: string, test: (path: string) => boolean): boolean {
  for (const entry of readdirSync(folder, { withFileTypes: true })) {
    const path = join(folder, entry.name);
    if (test(path)) return true;
    if (entry.isDirectory() && !skippedFolders.has(entry.name) && someEntry(path, test)) {
      return true;
    }
  }
  return false;
}

function globMatches(glob: string): boolean {
  const fixed = glob.slice(0, glob.indexOf("*"));
  const start = fixed.endsWith("/") ? fixed : dirname(fixed);
  if (!existsSync(start)) return false;
  const pattern = globPattern(glob);
  return someEntry(start, (path) => pattern.test(path));
}

function pathExists(token: string): boolean {
  if (token.startsWith("~/")) return existsSync(join(homedir(), token.slice(2)));
  if (token.startsWith("/")) return existsSync(token) || httpRoutes.includes(`"${token}"`);
  return roots.some((root) => {
    const candidate = join(repo, root, token);
    return token.includes("*") ? globMatches(candidate) : existsSync(candidate);
  });
}

function branchExists(token: string): boolean {
  if (!token.includes("*")) return branches.includes(token);
  const pattern = globPattern(token);
  return branches.some((branch) => pattern.test(branch));
}

const codeSpans = (text: string) => [...text.matchAll(/`([^`\n]+)`/g)].map((match) => match[1]);
const text = readFileSync(file, "utf8");
const prose = text.replace(/```[\s\S]*?```/g, "");
const problems: string[] = [];
let checked = 0;

for (const token of new Set(codeSpans(prose))) {
  if (!pathLike.test(token)) continue;
  const isBranchName = branchLike.test(token);
  if (!isBranchName && !token.includes("/") && !hasExtension.test(token)) continue;
  checked += 1;
  if (pathExists(token) || (isBranchName && branchExists(token))) continue;
  problems.push(`does not exist: ${token}`);
}

const branchRows = prose
  .split("\n")
  .filter((line) => line.startsWith("|"))
  .map((line) => line.split("|").map((cell) => cell.trim()));
const header = branchRows.findIndex((cells) => cells.includes("Unmerged"));
if (header === -1) problems.push("no Branches table with an Unmerged column");
for (const cells of header === -1 ? [] : branchRows.slice(header + 2)) {
  if (cells.length !== branchRows[header].length) break;
  const [inIntegration, unmerged] = [cells[2], cells[3]].map((cell) =>
    codeSpans(cell).filter((token) => branches.includes(token)),
  );
  for (const branch of inIntegration) {
    const ahead = aheadOfIntegration(branch);
    if (ahead > 0) problems.push(`${branch} is listed as merged but has ${ahead} unmerged commits`);
  }
  for (const branch of unmerged) {
    if (aheadOfIntegration(branch) === 0) problems.push(`${branch} is listed as unmerged but is merged`);
  }
}

const fesBranches = branches.filter((b) => b.startsWith("fes/") && `origin/${b}` !== integration);
const fesMerged = fesBranches.filter((branch) => aheadOfIntegration(branch) === 0);
const count = prose.match(/(\d+) of the (\d+) `fes\/\*` branches/);
if (count && (Number(count[1]) !== fesMerged.length || Number(count[2]) !== fesBranches.length)) {
  problems.push(`map says ${count[1]} of ${count[2]} fes/* branches are merged; origin has ${fesMerged.length} of ${fesBranches.length}`);
}

if (problems.length > 0) {
  console.error(`${file}: ${problems.length} problems in ${checked} names`);
  for (const problem of problems) console.error(`  ${problem}`);
  process.exit(1);
}
console.log(`${file}: ${checked} paths and branches exist, ${fesMerged.length} of ${fesBranches.length} fes/* branches are merged.`);
