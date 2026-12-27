// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { expect, test } from "bun:test";

import { currentPick } from "./agents";

const agents = [{ key: "starter:find-service" }, { key: "agent1" }];

test("a pick for the next chat stands while its agent is listed, or the list is loading", () => {
  expect(currentPick("starter:find-service", agents)).toBe("starter:find-service");
  expect(currentPick("agent1", agents)).toBe("agent1");
  expect(currentPick("agent1", undefined)).toBe("agent1");
});

test("a pick whose agent is gone counts as no agent, so the next chat still sends", () => {
  expect(currentPick("deleted", agents)).toBeNull();
  expect(currentPick(null, agents)).toBeNull();
});
