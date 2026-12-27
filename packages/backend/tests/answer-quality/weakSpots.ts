import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { gradeApp } from "./grade/app";
import type { Finding, Rule } from "./grade/findings";
import type { Question } from "./questions";

/* Weak spots we know about, by rule, in known-weak.json. The test fails on
   any that is not listed, so answers can only get better. */

const FILE = join(import.meta.dir, "known-weak.json");

type KnownWeak = Partial<Record<Rule, string[]>>;
export type WeakSpot = Finding & { id: string };

const knownWeak = (): KnownWeak => JSON.parse(readFileSync(FILE, "utf8"));

export async function findWeakSpots(questions: Question[]): Promise<WeakSpot[]> {
  const graded = await Promise.all(
    questions.map(async (question) => (await gradeApp(question)).map((finding) => ({ id: question.id, ...finding }))),
  );
  return graded.flat();
}

/** Splits what the grader found against the list: new ones, and listed ones that are fixed. */
export function compareWithKnown(found: WeakSpot[], known: KnownWeak = knownWeak()): { added: WeakSpot[]; fixed: string[] } {
  const isFound = new Set(found.map(({ rule, id }) => `${rule} ${id}`));
  return {
    added: found.filter(({ rule, id }) => !known[rule]?.includes(id)),
    fixed: Object.entries(known)
      .flatMap(([rule, ids]) => ids.map((id) => `${rule} ${id}`))
      .filter((key) => !isFound.has(key)),
  };
}

export function saveKnownWeak(found: WeakSpot[]): void {
  const known: KnownWeak = {};
  for (const { rule, id } of found) known[rule] = [...new Set([...(known[rule] ?? []), id])];
  writeFileSync(FILE, `${JSON.stringify(known, null, 2)}\n`);
}
