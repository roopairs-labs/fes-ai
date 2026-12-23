import { expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

import { createLoadSkillTool } from "../convex/inference/skills";

/* Review: em dashes reached users through strings like the load_skill
   errors. Replies must never use them, and the strings we write (errors,
   emails, tool notes the model repeats) set the example. This scans every
   string and template literal in the backend source. Comments are skipped. */

const EM_DASH = "\u2014";
const ROOT = join(import.meta.dir, "..");
const DIRS = ["convex", "scripts"];
/** Code, not copy: textMatch builds a dash-insensitive regex from this class. */
const ALLOWED = new Set(["convex/inference/textMatch.ts:[-\u2013\u2014]"]);

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (name === "node_modules" || name === "_generated") continue;
    if (statSync(path).isDirectory()) out.push(...sourceFiles(path));
    else if (/\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name)) out.push(path);
  }
  return out;
}

/** String, template and JSX text contents of a file, with line numbers. Comments and regex literals are skipped. */
function literals(source: string): Array<{ line: number; text: string }> {
  const found: Array<{ line: number; text: string }> = [];
  let i = 0;
  let line = 1;
  let lastSignificant = "";
  const templateDepth: number[] = [];
  let braceDepth = 0;
  const lineAt = (from: number, to: number) => {
    for (let k = from; k < to; k++) if (source[k] === "\n") line++;
  };
  const readString = (quote: string) => {
    const start = i;
    const startLine = line;
    i++;
    while (i < source.length && source[i] !== quote) {
      if (source[i] === "\\") i++;
      else if (source[i] === "\n" && quote !== "`") break;
      i++;
    }
    lineAt(start, i);
    found.push({ line: startLine, text: source.slice(start + 1, i) });
    i++;
  };
  const readTemplate = () => {
    const start = i;
    const startLine = line;
    while (i < source.length && source[i] !== "`") {
      if (source[i] === "\\") i += 2;
      else if (source[i] === "$" && source[i + 1] === "{") {
        found.push({ line: startLine, text: source.slice(start, i) });
        lineAt(start, i);
        i += 2;
        templateDepth.push(braceDepth);
        braceDepth++;
        return;
      } else i++;
    }
    lineAt(start, i);
    found.push({ line: startLine, text: source.slice(start, i) });
    i++;
  };
  while (i < source.length) {
    const ch = source[i]!;
    const next = source[i + 1];
    if (ch === "\n") {
      line++;
      i++;
      continue;
    }
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    if (ch === "/" && next === "/") {
      while (i < source.length && source[i] !== "\n") i++;
      continue;
    }
    if (ch === "/" && next === "*") {
      const end = source.indexOf("*/", i + 2);
      const stop = end < 0 ? source.length : end + 2;
      lineAt(i, stop);
      i = stop;
      continue;
    }
    if (ch === "/" && (lastSignificant === "" || /[(,=:[!&|?{};+\-*%<>~^]$/.test(lastSignificant) || /\b(return|typeof|case)$/.test(lastSignificant))) {
      // Regex literal.
      i++;
      let inClass = false;
      while (i < source.length && source[i] !== "\n") {
        if (source[i] === "\\") i++;
        else if (source[i] === "[") inClass = true;
        else if (source[i] === "]") inClass = false;
        else if (source[i] === "/" && !inClass) break;
        i++;
      }
      i++;
      lastSignificant = "/re/";
      continue;
    }
    if (ch === '"' || ch === "'") {
      readString(ch);
      lastSignificant = "str";
      continue;
    }
    if (ch === "`") {
      i++;
      readTemplate();
      lastSignificant = "str";
      continue;
    }
    if (ch === "{") braceDepth++;
    if (ch === "}") {
      braceDepth--;
      if (templateDepth.length > 0 && templateDepth[templateDepth.length - 1] === braceDepth) {
        templateDepth.pop();
        i++;
        readTemplate();
        lastSignificant = "str";
        continue;
      }
    }
    // JSX text between > and < on one line, roughly.
    if (ch === ">" && lastSignificant !== "" && /[A-Za-z0-9"'}\/]$/.test(lastSignificant)) {
      const end = source.indexOf("<", i + 1);
      const text = end < 0 ? "" : source.slice(i + 1, end);
      if (text.includes(EM_DASH) && !/[;=(){}]/.test(text)) found.push({ line, text });
    }
    const word = /^[A-Za-z_$][\w$]*/.exec(source.slice(i, i + 40));
    if (word) {
      lastSignificant = word[0];
      i += word[0].length;
      continue;
    }
    lastSignificant = ch;
    i++;
  }
  return found;
}

test("the scanner finds strings and skips comments and regexes", () => {
  const sample = `// a \u2014 comment\n/* b \u2014 */\nconst r = /[-\u2014]/;\nconst s = "x \u2014 y";\nconst t = \`a \${b} c \u2014 d\`;\n`;
  const hits = literals(sample).filter((l) => l.text.includes(EM_DASH));
  expect(hits.map((h) => h.line)).toEqual([4, 5]);
});

test("no string literal in the backend carries an em dash", () => {
  const offenders: string[] = [];
  for (const dir of DIRS) {
    for (const file of sourceFiles(join(ROOT, dir))) {
      for (const hit of literals(readFileSync(file, "utf8"))) {
        if (!hit.text.includes(EM_DASH) || ALLOWED.has(`${relative(ROOT, file)}:${hit.text}`)) continue;
        offenders.push(`${relative(ROOT, file)}:${hit.line}: ${hit.text.slice(0, 90)}`);
      }
    }
  }
  expect(offenders).toEqual([]);
});

test("load_skill errors read without em dashes", async () => {
  const tool = createLoadSkillTool({
    skills: [{ name: "Fryer not heating", description: "x" }],
    fetchSkill: async (name: string) => ({ name, instructions: "do things" }),
    onLoaded: async () => {},
  } as never);
  const run = (skill: string) => tool.execute!({ skill }, { toolCallId: "s", messages: [] } as never);
  const missing = String(await run("Nope"));
  expect(missing).toContain("no skill by that name");
  expect(missing).not.toContain(EM_DASH);
  await run("Fryer not heating");
  const again = String(await run("Fryer not heating"));
  expect(again).toContain("already loaded");
  expect(again).not.toContain(EM_DASH);
});
