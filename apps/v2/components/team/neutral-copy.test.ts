// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";

/* "Service Companies" means repair companies. Most people on Team and
   Integrations are restaurant or facility teams, so those screens use neutral
   words instead of calling every user a Service Company. */

const read = (path: string): string =>
  readFileSync(new URL(path, import.meta.url), "utf8");

test("the Team banner and Integrations heading use neutral copy", () => {
  const team = read("./team-view.tsx");
  expect(team).toContain("Your team's workspace: who's on it and what they can do.");
  expect(team).not.toContain("Your Service Company's");
  const integrations = read("../integrations/integrations-view.tsx");
  expect(integrations).toContain("Connect the apps you already use, so chats can work with them.");
  expect(integrations).not.toMatch(/service compan(y|ies)/i);
});
