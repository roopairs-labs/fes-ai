// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { describe, expect, test } from "bun:test";

import { GET } from "./route";

async function load() {
  const response = GET();
  const policy = response.headers.get("content-security-policy") ?? "";
  const html = await response.text();
  return {
    cacheControl: response.headers.get("cache-control"),
    allowed: /script-src 'nonce-([^']+)'/.exec(policy)?.[1],
    script: /<script nonce="([^"]+)"/.exec(html)?.[1],
  };
}

describe("GET /mermaid-frame", () => {
  test("the policy allows the script the document carries", async () => {
    const { allowed, script } = await load();
    expect(script).toMatch(/^[A-Za-z0-9+/]{22}==$/);
    expect(allowed).toBe(script);
  });

  test("a nonce is used for one response, which is never stored", async () => {
    const [first, second] = [await load(), await load()];
    expect(first.script).not.toBe(second.script);
    expect(first.cacheControl).toBe("no-store");
  });
});
