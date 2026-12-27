// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";

/* "Service Companies" means repair companies. Most people on Members and
   Integrations are restaurant or facility teams, so those screens use neutral
   words instead of calling every user a Service Company. */

const read = (path: string): string =>
  readFileSync(new URL(path, import.meta.url), "utf8");

test("the Members and Integrations headings use neutral copy", () => {
  const members = read("./members-section.tsx");
  expect(members).toContain("Who's on your team, and what they can do.");
  expect(members).not.toMatch(/service compan(y|ies)/i);
  const integrations = read("../integrations/integrations-view.tsx");
  expect(integrations).toContain("Connect the apps you already use, so chats can work with them.");
  expect(integrations).not.toMatch(/service compan(y|ies)/i);
});
