// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/* The production build's output ends up in a public GitHub Actions log. Convex
   prints a stored document when it doesn't match the schema, so the build
   leaves out what the document holds. */

const HEAD = 'Document with ID "j5767rb70f43wet00k2p58ba958mwb47" in table "messages" does not match the schema';
/** Convex 1.52's own words about a document that doesn't match. */
const REFUSALS = {
  "a value of another type": [
    `${HEAD}: Value does not match validator.`,
    "Path: .phases[0]",
    'Value: {kind: "image", prompt: "my private words"}',
    'Validator: v.object({kind: v.literal("image")})',
  ],
  "a field that isn't in the schema": [
    `${HEAD}: Object contains extra field \`content\` that is not in the validator.`,
    "",
    'Object: {content: "my private words", role: "user"}',
    "Validator: v.object({role: v.string()})",
  ],
  "a value that quotes a refusal": [
    `${HEAD}: Value does not match validator.`,
    "Path: .content",
    'Value: "my private words does not match the schema: my private words"',
    "Validator: v.object({role: v.string()})",
  ],
  "a value that isn't the literal": [
    `${HEAD}: \`"my private words"\` does not match literal validator \`v.literal("user")\`.Path: .role`,
  ],
};

let folder: string;
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "vercel-build-"));
});
afterEach(() => {
  rmSync(folder, { recursive: true, force: true });
});

/** Runs the build with a stand-in for `bunx convex deploy`. */
function build(lines: string[], exitCode: number) {
  writeFileSync(join(folder, "output"), `${lines.join("\n")}\n`);
  writeFileSync(join(folder, "bunx"), `#!/bin/sh\ncat "${folder}/output" >&2\nexit ${exitCode}\n`);
  chmodSync(join(folder, "bunx"), 0o755);
  const { stdout, stderr, status } = spawnSync("bash", [join(process.cwd(), "scripts/vercel-build.sh")], {
    encoding: "utf8",
    env: { ...process.env, PATH: `${folder}:${process.env.PATH}`, CONVEX_DEPLOY_KEY: "made-up" },
  });
  return { code: status, output: stdout + stderr };
}

describe("a document that doesn't match the schema", () => {
  for (const [why, lines] of Object.entries(REFUSALS)) {
    test(`${why}: the build fails and says where, not what`, () => {
      const { code, output } = build(["Pushing code to your Convex deployment...", "✖ Schema validation failed.", ...lines], 1);

      expect(code).toBe(1);
      expect(output).toContain("✖ Schema validation failed.");
      expect(output).toContain(HEAD);
      expect(output).not.toContain("my private words");
      for (const line of lines.filter((l) => /^(Path|Validator): /.test(l))) expect(output).toContain(line);
    });
  }
});

test("what a document holds stays out if Convex rewords its line", () => {
  const { code, output } = build(
    ["✖ Schema validation failed.", 'messages/j57 is invalid: "my private words"', 'Value: "my private words does not match the schema"', "Path: .role"],
    1,
  );
  expect(code).toBe(1);
  expect(output).toBe("✖ Schema validation failed.\nPath: .role\n");
});

test("a document written during the deploy is named the same way", () => {
  const { output } = build(['New document in table "messages" does not match the schema: `"my private words"` is wrong.'], 1);
  expect(output).toContain('New document in table "messages" does not match the schema.');
  expect(output).not.toContain("my private words");
});

describe("a refusal that isn't at the start of its line", () => {
  const refusal = `${HEAD}: \`"my private words"\` does not match literal validator.`;
  for (const line of [
    `✖ ${refusal}`,
    `  ${refusal}`,
    `Error: ${refusal}`,
    `\u001b[1;31m${refusal}\u001b[0m`,
    `✖ Schema validation failed: ${refusal}`,
    '[CONVEX M(seed:put)] Uncaught Error: New document in table "messages" does not match the schema: `"my private words"` is wrong.',
  ]) {
    test(`${JSON.stringify(line.slice(0, 40))}: says where, not what`, () => {
      const { output } = build([line, 'Value: "my private words"', "Path: .role"], 1);
      expect(output).toMatch(/ in table "messages" does not match the schema\. What it holds isn't shown.*\nPath: \.role\n$/);
      expect(output).not.toContain("my private words");
    });
  }

  test("in other words, it is cut where the document can start", () => {
    expect(build(['✖ Schema validation failed: messages/j57 is "my private words"'], 1).output).toBe("✖ Schema validation failed\n");
    expect(build(['✖ messages/j57 does not match the schema: "my private words"', 'Value: "my private words"'], 1).output).toBe("✖ messages/j57 does not match the schema\n");
  });
});

test("a document that quotes a refusal isn't named", () => {
  const quoted = 'New document in table "my_private_words" does not match the schema';
  const { output } = build([`${HEAD}: Value does not match validator.`, quoted, `Value: "${quoted}"`], 1);
  expect(output).toContain(HEAD);
  expect(output).not.toContain("my_private_words");
});

test("a line of the site's build that sounds like a refusal hides nothing", () => {
  const lines = ["next.config: images does not match the schema", "✔ Deployed Convex functions to https://example.convex.cloud"];
  expect(build(lines, 0)).toEqual({ code: 0, output: `${lines.join("\n")}\n` });
});

test("the build fails if the filter does, even when Convex is happy", () => {
  writeFileSync(join(folder, "node"), "#!/bin/sh\nexit 3\n");
  chmodSync(join(folder, "node"), 0o755);

  expect(build(["✔ Deployed Convex functions to https://example.convex.cloud"], 0).code).toBe(3);
});

test("a deploy that works prints all it said", () => {
  const lines = ["Schema validation complete.", "", "✔ Deployed Convex functions to https://example.convex.cloud"];
  expect(build(lines, 0)).toEqual({ code: 0, output: `${lines.join("\n")}\n` });
});
