import { afterEach, expect, test, vi } from "vitest";

import { connectedAppFor, connectedAppOauthClientFor } from "./config";

const ENDPOINT = "https://mcp.acme-jobs.example/mcp";
const CLIENT_ID = "fixture-public-client";
const configure = (entries: unknown[]) =>
  vi.stubEnv("FES_CONNECTED_APPS", JSON.stringify(entries));

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

test("a registered client applies only to the exact normalized endpoint", () => {
  configure([{ mcpUrl: ENDPOINT, oauthClientId: CLIENT_ID }]);
  expect(connectedAppOauthClientFor("HTTPS://MCP.Acme-Jobs.Example:443/mcp")).toEqual({
    kind: "registered", id: CLIENT_ID,
  });
  for (const other of [`${ENDPOINT}/`, `${ENDPOINT}?version=2`, "https://acme-jobs.example/mcp"]) {
    expect(connectedAppOauthClientFor(other)).toEqual({ kind: "unconfigured" });
  }
  expect(connectedAppFor(ENDPOINT)).toEqual({ mcpUrl: ENDPOINT });
});

test("duplicates without any configured client keep dynamic registration available", () => {
  configure([{ mcpUrl: ENDPOINT }, { mcpUrl: ENDPOINT }]);
  expect(connectedAppOauthClientFor(ENDPOINT)).toEqual({ kind: "unconfigured" });
});

test("a duplicate with any configured client cannot fall back to dynamic registration", () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  configure([
    { mcpUrl: ENDPOINT },
    { mcpUrl: "https://other.example/mcp", oauthClientId: CLIENT_ID },
    { mcpUrl: "HTTPS://MCP.ACME-JOBS.EXAMPLE:443/mcp", oauthClientId: CLIENT_ID, aiOff: null },
  ]);
  expect(connectedAppOauthClientFor(ENDPOINT)).toEqual({ kind: "invalid" });
  expect(warn.mock.calls).toEqual([["[connected apps] entries 0, 2 have an ambiguous oauthClientId"]]);
});

test.each([null, true, "", " client", "client\n", "x".repeat(513)])(
  "a named but unusable client cannot fall back to dynamic registration",
  (oauthClientId) => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    configure([{ mcpUrl: ENDPOINT, oauthClientId }]);
    expect(connectedAppOauthClientFor(ENDPOINT)).toEqual({ kind: "invalid" });
    expect(warn.mock.calls).toEqual([["[connected apps] entry 0 has an unreadable oauthClientId"]]);
  },
);

test("a marked answer setting is passed through only for the exact endpoint", () => {
  const answerBlock = { start: "<example_data>", end: "</example_data>" };
  configure([{ mcpUrl: ENDPOINT, answerBlock }]);
  expect(connectedAppFor(ENDPOINT)).toEqual({ mcpUrl: ENDPOINT, answerBlock });
  expect(connectedAppFor(`${ENDPOINT}/`)).toBeUndefined();
});
