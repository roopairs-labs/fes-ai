import { afterEach, beforeEach, expect, test } from "bun:test";

import { aiOffSentence } from "../../convex/connectedApps/aiOff";
import { connect, orders } from "./fakeApp";

const before = process.env.FES_CONNECTED_APPS;
beforeEach(() => {
  process.env.FES_CONNECTED_APPS = JSON.stringify([
    { mcpUrl: "https://orders.example.com/mcp", aiOff: { codes: ["AI_DISABLED"] } },
  ]);
});
afterEach(() => {
  if (before === undefined) delete process.env.FES_CONNECTED_APPS;
  else process.env.FES_CONNECTED_APPS = before;
});

test("a kept answer is out of reach once AI is turned off in its app", async () => {
  const app = connect([
    { orders: orders(320).rows },
    { result: { isError: true, content: [], structuredContent: { code: "AI_DISABLED" } } },
  ]);
  await app.call();
  await app.call();
  expect(await app.readRaw({ work: "count" })).toContain(aiOffSentence("Work Orders"));
  expect(await app.readRaw({ work: "count" })).toStartWith("No answer from an app is kept");
  expect(app.calls).toHaveLength(2);
});
