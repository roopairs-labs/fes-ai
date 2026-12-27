// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { describe, expect, test } from "bun:test";

import nextConfig from "../next.config";
import { framePolicy } from "./frame-policy";

/** The policy next.config.ts sends with a path, if any. */
async function policyFor(path: string): Promise<string | undefined> {
  const rules = (await nextConfig.headers?.()) ?? [];
  return rules
    .filter(({ source }) => new RegExp(`^${source}$`).test(path))
    .flatMap(({ headers }) => headers)
    .find(({ key }) => key === "Content-Security-Policy")?.value;
}

describe("where a frame may go", () => {
  test("every page keeps its frames to the app, Clerk, and mail or phone links", async () => {
    for (const path of ["/", "/thread/abc", "/visual/abc", "/share/abc", "/doc/abc", "/settings/account"]) {
      expect(await policyFor(path)).toBe(
        "frame-ancestors 'self'; frame-src 'self' https://challenges.cloudflare.com https://*.protect.clerk.com mailto: tel:",
      );
    }
  });

  test("only the app itself shows its pages in a frame", async () => {
    for (const path of ["/", "/sign-in", "/share/abc", "/connectors/verify", "/no-such-page"]) {
      expect((await policyFor(path))?.split("; ")).toContain("frame-ancestors 'self'");
    }
    expect(framePolicy("preview")).toStartWith("frame-ancestors 'self'; ");
  });

  test("the two frame documents keep the stricter policy they send themselves", async () => {
    expect(await policyFor("/artifact-frame")).toBeUndefined();
    expect(await policyFor("/mermaid-frame")).toBeUndefined();
    // Those two only, not an address that starts the same way.
    expect(await policyFor("/artifact-frame-x")).toBeDefined();
    expect(await policyFor("/mermaid-frame/x")).toBeDefined();
  });

  test("only a preview deployment lets in Vercel's toolbar", () => {
    expect(framePolicy("preview")).toEndWith(" https://vercel.live");
    expect(framePolicy("production")).not.toContain("vercel");
  });
});
