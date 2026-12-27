#!/usr/bin/env bun
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";

const USAGE = [
  "Branch census facts: one TSV row per remote branch, compared against the base branch.",
  "Never touches refs, the index or the working tree. Fetch first: git fetch --prune origin",
  "",
  "  bun scripts/fes/branch-census.ts [--remote origin] [--base main]",
  "  bun scripts/fes/branch-census.ts --check docs/fes/cloud/branch-census.md",
  "",
  "--check compares the tip, ahead and behind columns of the census table with the",
  "remote as fetched, and lists branches missing from either side. Exit 1 on drift.",
].join("\n");

type Facts = {
  branch: string;
  tip: string;
  tipDate: string;
  ahead: number;
  behind: number;
  mergeBase: string;
  mergeBaseDate: string;
  inBase: boolean;
  landed: string;
  cherry: string;
  mergeIntoBase: string;
  filesChanged: string;
  addedLinesInBase: string;
};

const args = process.argv.slice(2);
const option = (name: string, fallback: string) => {
  const at = args.indexOf(name);
  return at >= 0 && args[at + 1] ? args[at + 1] : fallback;
};

if (args.includes("--help") || args.includes("-h")) {
  console.log(USAGE);
  process.exit(0);
}

const remote = option("--remote", "origin");
const base = remote + "/" + option("--base", "main");
const checkPath = option("--check", "");

function run(gitArgs: string[]) {
  const result = spawnSync("git", gitArgs, { encoding: "utf8", maxBuffer: 1 << 28 });
  if (result.error) throw result.error;
  return { status: result.status ?? 1, stdout: result.stdout, stderr: result.stderr };
}

function git(...gitArgs: string[]) {
  const result = run(gitArgs);
  if (result.status !== 0) {
    throw new Error("git " + gitArgs.join(" ") + " failed: " + result.stderr.trim());
  }
  return result.stdout.trim();
}

const lines = (text: string) => (text === "" ? [] : text.split("\n"));
const short = (sha: string) => git("rev-parse", "--short=7", sha);
const isAncestor = (older: string, newer: string) =>
  run(["merge-base", "--is-ancestor", older, newer]).status === 0;

const baseTree = git("rev-parse", base + "^{tree}");
const baseFirstParents = lines(git("rev-list", "--first-parent", base));

function landedVia(tip: string) {
  const position = baseFirstParents.indexOf(tip);
  if (position >= 0) return "first-parent line";
  let newest = 0;
  let oldest = baseFirstParents.length - 1;
  while (newest < oldest) {
    const middle = Math.ceil((newest + oldest) / 2);
    if (isAncestor(tip, baseFirstParents[middle])) newest = middle;
    else oldest = middle - 1;
  }
  const entry = baseFirstParents[newest];
  return "merge " + short(entry);
}

function cherryCounts(ref: string) {
  const marks = lines(git("cherry", base, ref)).map((line) => line[0]);
  const count = (mark: string) => marks.filter((found) => found === mark).length;
  return count("+") + "+ " + count("-") + "-";
}

function mergeIntoBase(ref: string) {
  const result = run(["merge-tree", "--write-tree", "--name-only", base, ref]);
  const [tree, ...rest] = lines(result.stdout.trim());
  if (result.status === 0) {
    if (tree === baseTree) return "no-op";
    const touched = lines(git("diff", "--name-only", baseTree, tree)).length;
    return "clean, changes " + touched + " files";
  }
  const conflicted = new Set(rest.slice(0, rest.indexOf("")).filter(Boolean));
  return "conflicts in " + conflicted.size + " files";
}

function blobAt(ref: string, path: string) {
  const result = run(["rev-parse", "--verify", "--quiet", ref + ":" + path]);
  return result.status === 0 ? result.stdout.trim() : "absent";
}

function contentInBase(ref: string, mergeBase: string) {
  const changed = lines(git("diff", "--no-renames", "--name-only", mergeBase, ref));
  let identical = 0;
  let added = 0;
  let present = 0;
  for (const path of changed) {
    const baseBlob = blobAt(base, path);
    if (baseBlob === blobAt(ref, path)) identical += 1;
    const patch = run(["diff", "--no-renames", "-U0", mergeBase, ref, "--", path]).stdout;
    const addedLines = lines(patch)
      .filter((line) => line.startsWith("+") && !line.startsWith("+++"))
      .map((line) => line.slice(1).trim())
      .filter(Boolean);
    if (addedLines.length === 0) continue;
    const baseLines = new Set(
      baseBlob === "absent" ? [] : lines(run(["show", baseBlob]).stdout).map((line) => line.trim()),
    );
    added += addedLines.length;
    present += addedLines.filter((line) => baseLines.has(line)).length;
  }
  return {
    filesChanged: identical + "/" + changed.length,
    addedLinesInBase: present + "/" + added,
  };
}

function census(): Facts[] {
  const prefix = "refs/remotes/" + remote + "/";
  const refs = lines(git("for-each-ref", "--format=%(refname)", prefix))
    .filter((ref) => ref !== prefix + "HEAD")
    .sort();
  return refs.map((ref) => {
    const tipSha = git("rev-parse", ref);
    const [behind, ahead] = git("rev-list", "--left-right", "--count", base + "..." + ref)
      .split(/\s+/)
      .map(Number);
    const mergeBase = git("merge-base", base, ref);
    const inBase = mergeBase === tipSha;
    const content = inBase ? { filesChanged: "", addedLinesInBase: "" } : contentInBase(ref, mergeBase);
    return {
      branch: ref.slice(prefix.length),
      tip: short(tipSha),
      tipDate: git("log", "-1", "--format=%cs", ref),
      ahead,
      behind,
      mergeBase: short(mergeBase),
      mergeBaseDate: git("log", "-1", "--format=%cs", mergeBase),
      inBase,
      landed: inBase ? landedVia(tipSha) : "",
      cherry: inBase ? "" : cherryCounts(ref),
      mergeIntoBase: inBase ? "" : mergeIntoBase(ref),
      ...content,
    };
  });
}

const COLUMNS: (keyof Facts)[] = [
  "branch",
  "tip",
  "tipDate",
  "ahead",
  "behind",
  "mergeBase",
  "mergeBaseDate",
  "inBase",
  "landed",
  "cherry",
  "mergeIntoBase",
  "filesChanged",
  "addedLinesInBase",
];

function check(path: string, facts: Facts[]) {
  const cell = (text: string) => text.replace(/`/g, "").trim();
  const documented = new Map<string, string>();
  for (const line of lines(readFileSync(path, "utf8"))) {
    const cells = line.split("|").map(cell);
    if (cells.length < 7 || !/^[0-9a-f]{7}$/.test(cells[2])) continue;
    documented.set(cells[1], [cells[2], cells[4], cells[5]].join(" "));
  }
  const drift: string[] = [];
  for (const fact of facts) {
    const now = [fact.tip, fact.ahead, fact.behind].join(" ");
    const then = documented.get(fact.branch);
    if (then === undefined) drift.push("not in the census: " + fact.branch + " (" + now + ")");
    else if (then !== now) drift.push("moved: " + fact.branch + " census " + then + ", now " + now);
    documented.delete(fact.branch);
  }
  for (const branch of documented.keys()) drift.push("gone from the remote: " + branch);
  console.log(drift.length === 0 ? "census matches " + facts.length + " remote branches" : drift.join("\n"));
  process.exit(drift.length === 0 ? 0 : 1);
}

const facts = census();
if (checkPath) check(checkPath, facts);
console.log(COLUMNS.join("\t"));
for (const fact of facts) console.log(COLUMNS.map((column) => String(fact[column])).join("\t"));
