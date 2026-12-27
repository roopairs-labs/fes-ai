// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

import type { McpServer, TestConnectionResult } from "@/lib/mcp-servers";

import { ConnectionResult } from "./connection-result";
import { statusLine } from "./servers-card";

const text = (html: string) => html.replace(/<[^>]+>/g, "").replaceAll("&#x27;", "'");

describe("ConnectionResult", () => {
  const render = (result: Partial<TestConnectionResult>) =>
    renderToStaticMarkup(
      <ConnectionResult result={{ ok: true, toolCount: 0, tools: [], ...result }} />,
    );
  const named = (count: number) => ({
    toolCount: count,
    tools: Array.from({ length: count }, (_, index) => ({ name: `tool_${index + 1}` })),
  });

  test("counts the tools and names the first six, in green", () => {
    expect(text(render(named(1)))).toBe("Connected · 1 tool (tool_1)");
    expect(text(render(named(6)))).toBe(
      "Connected · 6 tools (tool_1, tool_2, tool_3, tool_4, tool_5, tool_6)",
    );
    const html = render(named(7));
    expect(text(html)).toEndWith("tool_5, tool_6, …)");
    expect(html).toContain("emerald");
    expect(html).toContain('role="status"');
  });

  test("a server without tools isn't green", () => {
    const html = render({});
    expect(text(html)).toBe("Connected, but this server has no tools yet, so chats can't use it.");
    expect(html).toContain("amber");
    expect(html).not.toContain("emerald");
  });

  test("a failure shows its reason, as an alert", () => {
    const html = render({ ok: false, error: "The server had a problem." });
    expect(text(html)).toBe("The server had a problem.");
    expect(html).toContain('role="alert"');
    expect(text(render({ ok: false }))).toBe("Couldn't connect.");
  });
});

describe("a server's status line", () => {
  const status = (server: Partial<McpServer>) =>
    text(
      renderToStaticMarkup(
        <>
          {statusLine({
            id: "s1" as McpServer["id"],
            name: "Tracker",
            url: "https://mcp.example.com/mcp",
            enabled: true,
            fromStore: false,
            authMode: "headers",
            headers: [{ key: "X-Key", hasValue: true }],
            oauthConnected: false,
            needsReauth: false,
            needsPermission: false,
            updatedAt: 0,
            ...server,
          })}
        </>,
      ),
    );

  test("says what to do about a refused key", () => {
    const lastError = "The server refused your key. Enter it again, or use a new one.";
    expect(status({ needsReauth: true, lastError })).toBe(`mcp.example.com · ${lastError}`);
    expect(status({ needsReauth: true })).toBe(
      "mcp.example.com · The server refused your key. Enter a new one.",
    );
  });

  test("asks to reconnect after an expired sign-in, whatever came back with it", () => {
    expect(status({ authMode: "oauth", needsReauth: true, lastError: "invalid_grant" })).toBe(
      "mcp.example.com · Sign-in expired. Reconnect",
    );
  });

  test("says when a tool needs another permission, and that the rest works", () => {
    const signedIn = { authMode: "oauth", oauthConnected: true, needsPermission: true } as const;
    expect(status({ ...signedIn, lastConnectedAt: 1 })).toBe(
      "mcp.example.com · Connected, but one tool needs another permission",
    );
    expect(status({ ...signedIn, needsReauth: true })).toBe(
      "mcp.example.com · Needs another permission. Reconnect",
    );
  });
});
