// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { describe, expect, test } from "bun:test";
import type { ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import type { McpServer } from "@/lib/mcp-servers";

import { McpServerForm } from "./mcp-server-form";

const noop = async () => undefined as never;
const render = (props: Partial<ComponentProps<typeof McpServerForm>>) =>
  renderToStaticMarkup(
    <McpServerForm onSave={noop} onTest={noop} onCancel={noop} {...props} />,
  );

/** Which of the form's buttons can't be pressed. */
const disabled = (html: string) =>
  [...html.matchAll(/<button([^>]*)>(.*?)<\/button>/g)]
    .filter(([, attributes]) => / disabled=""/.test(attributes))
    .map(([, , label]) => label.replace(/<[^>]+>/g, "").trim());

const SAVED: McpServer = {
  id: "s1" as McpServer["id"],
  name: "Tracker",
  url: "https://mcp.example.com/mcp",
  enabled: true,
  fromStore: false,
  authMode: "headers",
  headers: [{ key: "X-Key", hasValue: true }],
  oauthConnected: false,
  needsReauth: false,
  updatedAt: 0,
};

describe("McpServerForm", () => {
  test("a URL the server will refuse can still be sent, so the reason shows", () => {
    for (const url of ["mcp.example.com/mcp", "http://mcp.example.com/mcp"]) {
      const html = render({ initial: { name: "Tracker", url, authMode: "headers" } });
      expect(disabled(html)).toEqual([]);
    }
  });

  test("its buttons can be pressed without a name or a URL, to hear what's missing", () => {
    for (const [name, url] of [["Tracker", " "], [" ", "https://mcp.example.com/mcp"]]) {
      const html = render({ initial: { name, url, authMode: "headers" } });
      expect(disabled(html)).toEqual([]);
    }
  });

  test("it says which server it's for, and which header a box belongs to", () => {
    const headers = ["X-Key", "X-Team"].map((key) => ({ key, hasValue: true }));
    const html = render({ server: { ...SAVED, headers } });
    const labels = [...html.matchAll(/aria-label="([^"]+)"/g)].map(([, label]) => label);
    expect(labels).toEqual([
      "Edit Tracker",
      ...[1, 2].flatMap((n) => [`Header ${n} name`, `Header ${n} value`, `Remove header ${n}`]),
    ]);
    expect(render({})).toContain('aria-label="Add server"');
  });

  test("a saved header says its value is kept, and a new one asks for it", () => {
    expect(render({ server: SAVED })).toContain('placeholder="•••••• (unchanged)"');
    const preset = { name: "Tracker", url: SAVED.url, authMode: "headers" as const, headerKeys: ["X-Key"] };
    expect(render({ initial: preset })).not.toContain("unchanged");
  });

  test("a notice is read out when it appears", () => {
    expect(render({ notice: "Something changed." })).toMatch(/role="alert".*Something changed\./);
    expect(render({})).not.toContain('role="alert"');
  });
});
