// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { describe, expect, test } from "bun:test";

import { BINDING_READ_ALLOWLIST } from "@whirl/backend/convex/agentKit/policy";

import { withSite } from "../components/thread/artifacts/blocked-sites";
import nextConfig from "../next.config";
import { htmlFrameCsp } from "./html-frame-csp";
import { buildHtmlSrcDoc, buildSandboxedPreviewPage, buildStandaloneHtmlDoc } from "./html-frame";
import { firstPartyImageOrigins } from "./image-safety";

const DOCUMENTS = {
  "in the app": (html: string) => buildHtmlSrcDoc(html, { dark: false }),
  "in a new tab": (html: string) => buildSandboxedPreviewPage(html, "Chart", { dark: false }),
  "as a download": (html: string) => buildStandaloneHtmlDoc(html, "Chart", { dark: false }),
};

describe("what an HTML artifact may load", () => {
  for (const [where, build] of Object.entries(DOCUMENTS)) {
    test(`the policy comes before anything the artifact brings, ${where}`, () => {
      const [ours, artifact] = build("THE ARTIFACT").split("THE ARTIFACT");
      expect(ours).toContain(`<meta http-equiv="Content-Security-Policy" content="${htmlFrameCsp()}" />`);
      expect(artifact).toBeDefined();
    });
  }

  test("only what it brings along, and images from our own origins", () => {
    const policy = new Map(
      htmlFrameCsp()
        .split("; ")
        .map((directive) => directive.split(" "))
        .map(([name, ...sources]) => [name, sources]),
    );
    expect(policy.get("default-src")).toEqual(["'none'"]);
    expect(policy.get("img-src")).toEqual(["data:", "blob:", ...firstPartyImageOrigins()]);
    policy.delete("img-src");
    const ownThings = ["'none'", "'unsafe-inline'", "'unsafe-eval'", "data:", "blob:", "mailto:", "tel:"];
    expect([...policy.values()].flat().filter((source) => !ownThings.includes(source))).toEqual([]);
  });
});

describe("the line that names the blocked sites", () => {
  test("names each site once and stops growing", () => {
    const named = ["a.example", "b.example", "a.example", "c.example:8080", "d.example", "e.example"];
    expect(named.reduce(withSite, [])).toEqual(["a.example", "b.example", "c.example:8080", "d.example"]);
  });

  test("shows nothing that isn't a host", () => {
    for (const site of [undefined, 7, "", "Sign in again at a.example", "a.example/path", "<b>a.example</b>", "a".repeat(300)]) {
      expect(withSite([], site)).toEqual([]);
    }
  });
});

/** The policy next.config.ts sends with a page of the app, if any. */
async function pagePolicy(path: string): Promise<string> {
  const rules = (await nextConfig.headers?.()) ?? [];
  return rules
    .filter(({ source }) => new RegExp(`^${source}$`).test(path))
    .flatMap(({ headers }) => headers)
    .filter(({ key }) => key === "Content-Security-Policy")
    .map(({ value }) => value)
    .join("; ");
}

test("no artifact reads live data until HTML and React artifacts both have their policy", async () => {
  const html = buildHtmlSrcDoc("", { dark: false }).includes("default-src 'none'");
  const react = (await pagePolicy("/thread/abc")).includes("frame-src");
  if (!html || !react) expect(BINDING_READ_ALLOWLIST).toEqual({});
});
