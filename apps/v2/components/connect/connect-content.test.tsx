// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

import { HomeFooter } from "@/components/home-footer";
import { CONNECT_APPS, FES_MCP_URL } from "@/lib/connect";
import { ConnectContent } from "./connect-content";

/* Renders /connect and the home footer to HTML and checks what a restaurant
   owner would see: the address, both apps' steps, and the privacy note. */

const html = renderToStaticMarkup(<ConnectContent />);
const text = html.replace(/<[^>]+>/g, " ").replace(/&#x27;|&apos;/g, "'");

describe("/connect", () => {
  test("shows the MCP address with a copy button", () => {
    expect(FES_MCP_URL).toBe("https://fes.directory/mcp/fes");
    expect(html).toContain(`data-testid="connect-url"`);
    expect(text).toContain(FES_MCP_URL);
    expect(html).toContain(`aria-label="Copy address"`);
  });

  test("gives steps for both ChatGPT and Claude", () => {
    expect(CONNECT_APPS.map((app) => app.name).sort()).toEqual(["ChatGPT", "Claude"]);
    for (const app of CONNECT_APPS) {
      expect(app.steps.length).toBeGreaterThan(2);
      expect(text).toContain(app.name);
      for (const step of app.steps) expect(text).toContain(step);
    }
    expect(text).toContain("Add custom connector");
    expect(text).toContain("Add custom MCP server");
    expect(text).toContain("No authentication");
  });

  test("says what it can do and how private it is", () => {
    expect(text).toContain("What it can do");
    expect(text).toContain("Service Companies");
    expect(text).toContain("Read-only");
    expect(text).toContain("Public directory data only");
    expect(text).toContain("No login");
  });

  test("uses the house style: no em dashes, no 'shop'", () => {
    expect(text).not.toContain("\u2014");
    expect(text.toLowerCase()).not.toMatch(/\bshops?\b/);
  });
});

describe("home footer", () => {
  test("links to /connect", () => {
    const footer = renderToStaticMarkup(<HomeFooter />);
    expect(footer).toContain(`href="/connect"`);
    expect(footer).toContain("Use in ChatGPT or Claude");
  });
});
