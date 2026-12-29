import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { connectedAppFor } from "./config";

const ACME = "https://mcp.acme-jobs.example/mcp";
const aiOff = { codes: ["AI_DISABLED"] };
const configure = (value: unknown) =>
  vi.stubEnv("FES_CONNECTED_APPS", typeof value === "string" ? value : JSON.stringify(value));

let warned: string[] = [];
beforeEach(() => {
  warned = [];
  vi.spyOn(console, "warn").mockImplementation((line: string) => void warned.push(line));
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

test("an app is found by its exact address, however that is written", () => {
  configure([{ mcpUrl: ACME, aiOff }]);
  expect(connectedAppFor("HTTPS://MCP.acme-jobs.example:443/mcp")).toEqual({ mcpUrl: ACME, aiOff });
  for (const other of [`${ACME}/`, `${ACME}?a=1`, "https://acme-jobs.example/mcp", "http://mcp.acme-jobs.example/mcp", "Acme Jobs"]) {
    expect(connectedAppFor(other)).toBeUndefined();
  }
  expect(warned).toEqual([]);
});

test("without the variable there are no apps, and nothing to warn about", () => {
  vi.stubEnv("FES_CONNECTED_APPS", undefined);
  expect(connectedAppFor(ACME)).toBeUndefined();
  configure(" ");
  expect(connectedAppFor(ACME)).toBeUndefined();
  expect(warned).toEqual([]);
});

test("a value that isn't a list is ignored, and never repeated in the log", () => {
  for (const value of ["{not json", { mcpUrl: ACME }]) {
    configure(value);
    expect(connectedAppFor(ACME)).toBeUndefined();
  }
  expect(warned).toHaveLength(2);
  expect(warned.join()).not.toContain("acme");
});

test("one bad entry or part doesn't take the others down", () => {
  const partialApprovals = { update_job: { changes: "changes" } };
  const openedRecord = { metaKey: "example.com/opened-record" };
  const good = { mcpUrl: ACME, partialApprovals, openedRecord };
  configure([null, { mcpUrl: "http://mcp.acme-jobs.example/mcp" }, { ...good, aiOff: { codes: [] } }]);
  expect(connectedAppFor(ACME)).toEqual(good);
  expect(warned).toHaveLength(3);
});

test.each([[{ codes: "AI_DISABLED" }], [{ codes: [403] }], [{ codes: [" "] }], [{ codes: ["off"], field: 1 }], [[]], ["AI_DISABLED"], [null]])(
  "an unreadable rule is no rule: %j",
  (rule) => {
    configure([{ mcpUrl: ACME, aiOff: rule }]);
    expect(connectedAppFor(ACME)).toEqual({ mcpUrl: ACME });
  },
);

test("only true asks for the sign-in check", () => {
  configure([{ mcpUrl: ACME, checkSignIn: true }]);
  expect(connectedAppFor(ACME)).toEqual({ mcpUrl: ACME, checkSignIn: true });
  configure([{ mcpUrl: ACME, checkSignIn: false }]);
  expect(connectedAppFor(ACME)).toEqual({ mcpUrl: ACME });
  expect(warned).toEqual([]);
  configure([{ mcpUrl: ACME, checkSignIn: "yes" }]);
  expect(connectedAppFor(ACME)).toEqual({ mcpUrl: ACME });
  expect(warned).toHaveLength(1);
});
