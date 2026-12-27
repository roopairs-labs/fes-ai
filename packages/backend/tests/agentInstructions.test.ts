import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/* AGENTS.md is a link to CLAUDE.md, so every coding agent reads the same rules.
   Linux tells upper and lower case apart in file names and a Mac doesn't, so a
   link that works on a Mac can still lead nowhere on Linux, where CI runs. */

const ROOT = join(import.meta.dir, "../../..");
const read = (name: string) => readFileSync(join(ROOT, name), "utf8");

test("AGENTS.md opens the same rules as CLAUDE.md", () => {
  expect(read("AGENTS.md")).toBe(read("CLAUDE.md"));
});
