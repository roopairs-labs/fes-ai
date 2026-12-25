// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { describe, expect, test } from "bun:test";

import { artifactFrameCsp } from "./artifact-frame-csp";
import { frameOrigin } from "./frame-origin";
import { mermaidFrameCsp } from "./mermaid-frame";

/* WebKit resolves CSP 'self' against a sandboxed frame's opaque origin, so
   the frames' own runtime script is refused on Safari and iOS unless the real
   origin is named next to 'self' (WebKit bug 316847). */

const SITE = "https://ai.fes.directory";
const env = {
  VERCEL_URL: "fes-ai-abc123-team.vercel.app",
  VERCEL_BRANCH_URL: "fes-ai-git-branch-team.vercel.app",
  VERCEL_PROJECT_PRODUCTION_URL: "fes-ai.vercel.app",
};
const request = (url: string, headers: Record<string, string> = {}) => new Request(url, { headers });

describe("frameOrigin", () => {
  test("the site, this deployment's Vercel hosts and localhost are used as they come", () => {
    expect(frameOrigin(request("https://ai.fes.directory/mermaid-frame"), env, SITE)).toBe(SITE);
    expect(frameOrigin(request("https://fes-ai-abc123-team.vercel.app/mermaid-frame"), env, SITE)).toBe("https://fes-ai-abc123-team.vercel.app");
    expect(frameOrigin(request("https://fes-ai-git-branch-team.vercel.app/x"), env, SITE)).toBe("https://fes-ai-git-branch-team.vercel.app");
    expect(frameOrigin(request("http://localhost:3000/mermaid-frame"), env, SITE)).toBe("http://localhost:3000");
    expect(frameOrigin(request("http://127.0.0.1:4517/mermaid-frame"), env, SITE)).toBe("http://127.0.0.1:4517");
  });

  test("forwarded host and proto win over the internal URL", () => {
    const forwarded = request("http://10.0.0.5:3000/mermaid-frame", {
      "x-forwarded-host": "ai.fes.directory",
      "x-forwarded-proto": "https",
    });
    expect(frameOrigin(forwarded, env, SITE)).toBe(SITE);
  });

  test("a spoofed host falls back to the site URL", () => {
    expect(frameOrigin(request("https://attacker.example/mermaid-frame"), env, SITE)).toBe(SITE);
    expect(frameOrigin(request("https://fes-ai-evil.vercel.app/mermaid-frame"), env, SITE)).toBe(SITE);
    const spoofed = request("https://ai.fes.directory/mermaid-frame", { "x-forwarded-host": "attacker.example; script-src *" });
    expect(frameOrigin(spoofed, env, SITE)).toBe(SITE);
  });
});

describe("frame CSPs name the origin next to 'self'", () => {
  const directive = (csp: string, name: string) =>
    csp
      .split(";")
      .map((part) => part.trim())
      .find((part) => part.split(/\s+/)[0] === name);

  test("mermaid frame", () => {
    const csp = mermaidFrameCsp(SITE);
    expect(directive(csp, "script-src")).toBe(`script-src 'self' ${SITE}`);
    expect(directive(csp, "img-src")).toBe("img-src data:");
    expect(directive(csp, "connect-src")).toBe("connect-src 'none'");
  });

  test("artifact frame: script-src and img-src, nothing else changed", () => {
    const csp = artifactFrameCsp(SITE, "https://happy-otter-123.convex.cloud");
    expect(directive(csp, "script-src")).toBe(`script-src 'self' ${SITE} 'unsafe-eval' 'wasm-unsafe-eval'`);
    expect(directive(csp, "img-src")).toBe(`img-src 'self' ${SITE} data: blob: https://happy-otter-123.convex.cloud`);
    expect(directive(csp, "connect-src")).toBe("connect-src 'none'");
    expect(directive(csp, "style-src")).toBe("style-src 'unsafe-inline'");
    expect(directive(csp, "font-src")).toBe("font-src data:");
    expect(artifactFrameCsp(SITE, undefined)).toContain(`img-src 'self' ${SITE} data: blob:;`);
  });
});
