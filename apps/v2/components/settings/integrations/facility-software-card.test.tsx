// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { describe, expect, mock, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

import type { McpServer } from "@/lib/mcp-servers";

/* The Facility software card against fake server rows: which vendors offer
   a button, which say "Coming soon", and that none of the latter link out. */

let rows: McpServer[] | undefined = [];
const noop = async () => undefined as never;
mock.module("@/lib/mcp-servers", () => ({
  useMcpServers: () => ({
    servers: rows,
    addServer: noop,
    testConnection: noop,
    startOAuth: noop,
  }),
}));

const { FacilitySoftwareCard } = await import("./facility-software-card");

const text = (html: string) =>
  html.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ");

function rowText(html: string, name: string, next: string) {
  const t = text(html);
  return t.slice(t.indexOf(name), t.indexOf(next));
}

describe("FacilitySoftwareCard", () => {
  test("offers Connect, Add API keys and Coming soon, with no links", () => {
    rows = [];
    const html = renderToStaticMarkup(<FacilitySoftwareCard />);
    expect(rowText(html, "MaintainX", "FMX")).toContain("Connect");
    expect(rowText(html, "FMX", "Limble")).toContain("Connect");
    expect(rowText(html, "Limble", "Ecotrak")).toContain("Add API keys");
    expect(rowText(html, "Ecotrak", "ServiceChannel")).toContain("Coming soon");
    expect(text(html).match(/Coming soon/g)?.length).toBe(5);
    expect(html.includes("<a ")).toBe(false);
  });

  test("a connected row shows Connected and drops its button", () => {
    rows = [
      {
        id: "s1" as McpServer["id"],
        name: "MaintainX",
        url: "https://mcp.maintainx.com/mcp",
        enabled: true,
        fromStore: false,
        authMode: "oauth",
        headers: [],
        oauthConnected: true,
        needsReauth: false,
        updatedAt: 0,
      },
    ];
    const html = renderToStaticMarkup(<FacilitySoftwareCard />);
    const mx = rowText(html, "MaintainX", "FMX");
    expect(mx).toContain("Connected");
    expect(mx).not.toContain("Connect ");
  });
});
