// Fetch third-party agent skills as local-only copies pinned by commit and
// sha256. Nothing here is redistributed: the manifest is checked in, the
// fetched files are gitignored. Only text files are downloaded and written.
// Nothing fetched is executed.
//
//   bun scripts/agent-skills/sync.ts install [--reference]  fetch, verify, write
//   bun scripts/agent-skills/sync.ts verify  [--reference]  check local copies
//   bun scripts/agent-skills/sync.ts lock                   re-pin file hashes
//
// See docs/fes/beta-tooling.md.
import { createHash } from "node:crypto";
import { existsSync, lstatSync, readdirSync, readFileSync, readlinkSync } from "node:fs";
import { mkdir, rename, rm, symlink, writeFile } from "node:fs/promises";
import { dirname, join, relative } from "node:path";

type Mode = "install" | "reference";
type SkillPin = {
  name: string;
  repo: string; // owner/name on GitHub
  commit: string; // full 40-char sha
  path: string; // skill folder inside the repo
  mode: Mode;
  license: string;
  why: string;
  files: Record<string, string>; // path relative to the skill folder -> sha256
};
type Manifest = { version: 1; skills: SkillPin[] };

const ROOT = join(import.meta.dir, "..", "..");
const MANIFEST_PATH = join(import.meta.dir, "manifest.json");
const TRACKED_LOCK = join(ROOT, "skills-lock.json");
const SHA = /^[0-9a-f]{40}$/;
const NAME = /^[a-z0-9][a-z0-9-]*$/;

const targetDir = (pin: SkillPin) =>
  join(ROOT, ".agents", pin.mode === "install" ? "skills" : "reference-skills", pin.name);
const claudeLink = (pin: SkillPin) => join(ROOT, ".claude", "skills", pin.name);
const rawUrl = (pin: SkillPin, file: string) =>
  `https://raw.githubusercontent.com/${pin.repo}/${pin.commit}/${pin.path}/${file}`;
const sha256 = (bytes: Uint8Array) => `sha256:${createHash("sha256").update(bytes).digest("hex")}`;

function loadManifest(): Manifest {
  const manifest = JSON.parse(readFileSync(MANIFEST_PATH, "utf8")) as Manifest;
  const tracked = new Set(Object.keys(JSON.parse(readFileSync(TRACKED_LOCK, "utf8")).skills));
  const seen = new Set<string>();
  for (const pin of manifest.skills) {
    if (!NAME.test(pin.name)) throw new Error(`bad skill name: ${pin.name}`);
    if (!SHA.test(pin.commit)) throw new Error(`${pin.name}: commit must be a full sha`);
    if (pin.mode !== "install" && pin.mode !== "reference") throw new Error(`${pin.name}: bad mode`);
    if (tracked.has(pin.name)) throw new Error(`${pin.name} is already a tracked skill in skills-lock.json`);
    if (seen.has(pin.name)) throw new Error(`duplicate pin: ${pin.name}`);
    seen.add(pin.name);
    for (const file of Object.keys(pin.files)) {
      if (file.startsWith("/") || file.split("/").includes("..")) throw new Error(`${pin.name}: unsafe path ${file}`);
    }
  }
  return manifest;
}

async function download(url: string): Promise<Uint8Array> {
  const res = await fetch(url, { redirect: "error" });
  if (!res.ok) throw new Error(`${res.status} ${url}`);
  return new Uint8Array(await res.arrayBuffer());
}

function selected(manifest: Manifest, withReference: boolean) {
  return manifest.skills.filter((pin) => pin.mode === "install" || withReference);
}

function listFiles(dir: string): string[] {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => relative(dir, join(entry.parentPath, entry.name)))
    .sort();
}

async function install(manifest: Manifest, withReference: boolean) {
  for (const pin of selected(manifest, withReference)) {
    const files = Object.entries(pin.files);
    if (files.length === 0) throw new Error(`${pin.name}: no pinned files, run lock first`);
    const staged = new Map<string, Uint8Array>();
    for (const [file, expected] of files) {
      const bytes = await download(rawUrl(pin, file));
      const actual = sha256(bytes);
      if (actual !== expected) throw new Error(`${pin.name}/${file}: sha256 ${actual} != pinned ${expected}`);
      staged.set(file, bytes);
    }
    // Write to a sibling temp folder, then swap, so a failed run leaves the old copy.
    const dest = targetDir(pin);
    const temp = `${dest}.tmp-${process.pid}`;
    await rm(temp, { recursive: true, force: true });
    for (const [file, bytes] of staged) {
      await mkdir(dirname(join(temp, file)), { recursive: true });
      await writeFile(join(temp, file), bytes);
    }
    await rm(dest, { recursive: true, force: true });
    await mkdir(dirname(dest), { recursive: true });
    await rename(temp, dest);
    if (pin.mode === "install") {
      const link = claudeLink(pin);
      await mkdir(dirname(link), { recursive: true });
      await rm(link, { force: true });
      await symlink(relative(dirname(link), dest), link);
    }
    console.log(`${pin.mode === "install" ? "installed" : "reference"} ${pin.name} (${files.length} files) ${pin.repo}@${pin.commit.slice(0, 12)}`);
  }
}

function verify(manifest: Manifest, withReference: boolean): boolean {
  let ok = true;
  const fail = (message: string) => {
    ok = false;
    console.error(`FAIL ${message}`);
  };
  for (const pin of selected(manifest, withReference)) {
    const before = ok;
    const dest = targetDir(pin);
    if (!existsSync(dest)) {
      fail(`${pin.name}: missing, run install`);
      continue;
    }
    const expected = Object.keys(pin.files).sort();
    const actual = listFiles(dest);
    for (const extra of actual.filter((file) => !(file in pin.files))) fail(`${pin.name}/${extra}: not in manifest`);
    for (const file of expected) {
      const path = join(dest, file);
      if (!existsSync(path)) fail(`${pin.name}/${file}: missing`);
      else if (sha256(readFileSync(path)) !== pin.files[file]) fail(`${pin.name}/${file}: sha256 mismatch`);
    }
    if (pin.mode === "install") {
      const link = claudeLink(pin);
      const want = relative(dirname(link), dest);
      if (!existsSync(link) || !lstatSync(link).isSymbolicLink() || readlinkSync(link) !== want) {
        fail(`${pin.name}: .claude/skills link should point to ${want}`);
      }
    }
    if (ok && before) console.log(`ok ${pin.name} (${expected.length} files)`);
  }
  return ok;
}

type TreeEntry = { path: string; type: string };

async function lock(manifest: Manifest) {
  for (const pin of manifest.skills) {
    const res = await fetch(`https://api.github.com/repos/${pin.repo}/git/trees/${pin.commit}?recursive=1`, {
      headers: { accept: "application/vnd.github+json" },
    });
    if (!res.ok) throw new Error(`${res.status} listing ${pin.repo}@${pin.commit}`);
    const tree = (await res.json()) as { truncated: boolean; tree: TreeEntry[] };
    if (tree.truncated) throw new Error(`${pin.repo}: tree truncated, cannot pin reliably`);
    const prefix = `${pin.path}/`;
    const blobs = tree.tree.filter((entry) => entry.type === "blob" && entry.path.startsWith(prefix));
    if (blobs.length === 0) throw new Error(`${pin.name}: nothing under ${pin.path} at ${pin.commit}`);
    const files: Record<string, string> = {};
    for (const blob of blobs.sort((a, b) => a.path.localeCompare(b.path))) {
      const file = blob.path.slice(prefix.length);
      files[file] = sha256(await download(rawUrl(pin, file)));
    }
    pin.files = files;
    console.log(`locked ${pin.name} (${blobs.length} files)`);
  }
  await writeFile(MANIFEST_PATH, `${JSON.stringify(manifest, null, 2)}\n`);
}

const [command, ...flags] = process.argv.slice(2);
const withReference = flags.includes("--reference");
const manifest = loadManifest();
if (command === "install") await install(manifest, withReference);
else if (command === "verify") process.exit(verify(manifest, withReference) ? 0 : 1);
else if (command === "lock") await lock(manifest);
else {
  console.error("usage: bun scripts/agent-skills/sync.ts install|verify [--reference] | lock");
  process.exit(2);
}
