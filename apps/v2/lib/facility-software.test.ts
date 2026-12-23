// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { describe, expect, test } from "bun:test";

import {
  FACILITY_PRESETS,
  installedFor,
  presetState,
  sameMcpUrl,
  type FacilityPreset,
} from "./facility-software";
import type { McpServer } from "./mcp-servers";

function server(over: Partial<McpServer>): McpServer {
  return {
    id: "s1" as McpServer["id"],
    name: "X",
    url: "https://mcp.maintainx.com/mcp",
    enabled: true,
    fromStore: false,
    authMode: "oauth",
    headers: [],
    oauthConnected: false,
    needsReauth: false,
    updatedAt: 0,
    ...over,
  };
}

const byId = (id: string) => FACILITY_PRESETS.find((p) => p.id === id)!;

describe("facility presets", () => {
  test("connectable presets use https and unique ids", () => {
    const ids = new Set<string>();
    for (const p of FACILITY_PRESETS) {
      expect(ids.has(p.id)).toBe(false);
      ids.add(p.id);
      if (p.kind !== "soon") expect(p.url.startsWith("https://")).toBe(true);
    }
  });

  test("coming-soon presets carry no URL to click", () => {
    for (const p of FACILITY_PRESETS.filter((p) => p.kind === "soon")) {
      expect("url" in p).toBe(false);
      expect((p as FacilityPreset & { kind: "soon" }).reason.length).toBeGreaterThan(0);
    }
  });

  test("copy has no em dashes", () => {
    expect(JSON.stringify(FACILITY_PRESETS).includes("\u2014")).toBe(false);
  });
});

describe("sameMcpUrl", () => {
  test("ignores host case, trailing slash and query", () => {
    expect(
      sameMcpUrl("https://MCP.MaintainX.com/mcp/", "https://mcp.maintainx.com/mcp?x=1"),
    ).toBe(true);
  });
  test("different paths differ", () => {
    expect(sameMcpUrl("https://a.com/mcp", "https://a.com/mcp/tools")).toBe(false);
  });
});

describe("installedFor / presetState", () => {
  const mx = byId("maintainx");
  const limble = byId("limble");

  test("no row: available", () => {
    expect(installedFor(mx, [])).toBeUndefined();
    expect(presetState(mx, undefined)).toBe("available");
  });

  test("reuses the existing row by URL", () => {
    const row = server({ url: "https://mcp.maintainx.com/mcp/" });
    expect(installedFor(mx, [server({ url: "https://other.example/mcp" }), row])).toBe(row);
  });

  test("oauth row walks connect, connected, reauth", () => {
    expect(presetState(mx, server({}))).toBe("needs_connect");
    expect(presetState(mx, server({ oauthConnected: true }))).toBe("connected");
    expect(presetState(mx, server({ oauthConnected: true, needsReauth: true }))).toBe(
      "needs_reauth",
    );
  });

  test("header row needs a saved value to count as connected", () => {
    const base = { url: limble.kind === "soon" ? "" : limble.url, authMode: "headers" as const };
    expect(presetState(limble, server({ ...base, headers: [{ key: "Limble-Client-ID", hasValue: false }] }))).toBe(
      "needs_connect",
    );
    expect(presetState(limble, server({ ...base, headers: [{ key: "Limble-Client-ID", hasValue: true }] }))).toBe(
      "connected",
    );
  });

  test("coming soon never matches a row", () => {
    const eco = byId("ecotrak");
    expect(installedFor(eco, [server({ url: "https://api.ecotrak.com/mcp" })])).toBeUndefined();
    expect(presetState(eco, undefined)).toBe("soon");
  });
});
