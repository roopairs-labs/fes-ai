// @ts-expect-error Bun provides this module to its runner, not the app's tsconfig.
import { afterAll, beforeAll, expect, mock, test } from "bun:test";
import { renderToReadableStream, renderToStaticMarkup } from "react-dom/server";

import type { AiPlanProvider } from "@whirl/backend/convex/aiPlans/tables";

/* The line under the sign-up form. */

let active = false;
let answer: unknown;
const convex = { ...(await import("convex/react")) };
mock.module("convex/react", () => ({
  ...convex,
  useQueries: (queries: never) => (active ? { features: answer } : convex.useQueries(queries)),
}));
const { SignUpPlanLine } = await import("./sign-up-plan-line");

beforeAll(() => {
  active = true;
});
afterAll(() => {
  active = false;
});

const wordsIn = (html: string) => html.replace(/<[^>]+>/g, "").replace(/&#x27;/g, "'");

function line(features: unknown) {
  answer = features;
  return wordsIn(renderToStaticMarkup(<SignUpPlanLine />));
}

/** On a page that asks as it is built. */
async function builtLine(known: AiPlanProvider[]) {
  const page = await renderToReadableStream(<SignUpPlanLine known={Promise.resolve(known)} />);
  await page.allReady;
  return wordsIn(await new Response(page).text());
}
const LINK = " How it works (opens in a new tab)";

test("nothing is said before the answer, when it fails, or while no plan is on for everyone", () => {
  expect(line(undefined)).toBe("");
  expect(line(new Error("Server Error"))).toBe("");
  expect(line({ aiPlans: [] })).toBe("");
  expect(line({})).toBe("");
});

test.each<[AiPlanProvider[], string]>([
  [["chatgpt"], "You can use your own ChatGPT plan. It's a gray area."],
  [["grok"], "You can use your own Grok plan. It's a gray area."],
  [["chatgpt", "grok"], "You can use your own ChatGPT or Grok plan. It's a gray area."],
  [["claude"], "You can use your own Claude plan, but Anthropic's terms don't allow it."],
  [
    ["chatgpt", "grok", "claude"],
    "You can use your own ChatGPT, Grok or Claude plan. It's a gray area, and Anthropic's terms don't allow it for Claude.",
  ],
])("with %j it names those and links to the page", (aiPlans: AiPlanProvider[], says: string) => {
  expect(line({ aiPlans })).toBe(says + LINK);
});

test("what a page was built knowing wins over asking", async () => {
  answer = undefined;
  expect(await builtLine(["chatgpt"])).toContain("ChatGPT");
  answer = { aiPlans: ["chatgpt"] };
  expect(await builtLine([])).toBe("");
});
