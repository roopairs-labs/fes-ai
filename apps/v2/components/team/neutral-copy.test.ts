// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";

/* "Service Companies" means repair companies. Most people on Team and
   Connectors are restaurant or facility teams, so those screens use neutral
   words instead of calling every user a Service Company. */

const read = (path: string): string =>
  readFileSync(new URL(path, import.meta.url), "utf8");

test("the Team banner and Connectors heading use neutral copy", () => {
  const team = read("./team-view.tsx");
  expect(team).toContain("Your team's workspace: who's on it and what they can do.");
  expect(team).not.toContain("Your Service Company's");
  const connectors = read("../settings/connectors/connectors-section.tsx");
  expect(connectors).toContain('title="Popular apps"');
  expect(connectors).not.toMatch(/Popular with service companies/i);
});
