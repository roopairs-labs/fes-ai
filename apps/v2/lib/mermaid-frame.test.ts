// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { describe, expect, test } from "bun:test";

import {
  MAX_MERMAID_SOURCE,
  MERMAID_FRAME_SANDBOX,
  MERMAID_RUNTIME_PATH,
  createFrameRenderer,
  mermaidFrameCsp,
  mermaidFrameShell,
  mermaidSvgId,
  readFrameMessage,
  readRenderRequest,
  type MermaidLike,
} from "./mermaid-frame";
import { MERMAID_SANITIZE, MERMAID_SECURE_KEYS } from "./mermaid-safety";

const NONCE = "q83vEjRWeJCrze8SNFZ4kA==";
const MERMAID_FRAME_CSP = mermaidFrameCsp(NONCE);
const MERMAID_FRAME_SHELL = mermaidFrameShell(NONCE);

function directive(name: string): string | undefined {
  return MERMAID_FRAME_CSP.split(";")
    .map((part) => part.trim())
    .find((part) => part.split(/\s+/)[0] === name);
}

describe("mermaid frame policy", () => {
  test("nothing can be fetched: no network source anywhere in the CSP", () => {
    expect(directive("default-src")).toBe("default-src 'none'");
    expect(directive("connect-src")).toBe("connect-src 'none'");
    expect(directive("img-src")).toBe("img-src data:");
    expect(directive("font-src")).toBe("font-src data:");
    expect(MERMAID_FRAME_CSP).not.toMatch(/https?:|\*|blob:|unsafe-eval|wasm/);
  });

  test("what default-src doesn't cover is closed too", () => {
    expect(directive("base-uri")).toBe("base-uri 'none'");
    expect(directive("form-action")).toBe("form-action 'none'");
    expect(directive("frame-ancestors")).toBe("frame-ancestors 'self'");
  });

  test("the runtime is allowed by nonce alone, so the policy depends on no host", () => {
    // Safari 16.4 to 26.4 resolves 'self' against the sandbox's opaque origin
    // and refuses the runtime (WebKit bug 316847).
    expect(directive("script-src")).toBe(`script-src 'nonce-${NONCE}'`);
  });

  test("the frame is sandboxed without same-origin, both on the iframe and in the CSP", () => {
    expect(MERMAID_FRAME_SANDBOX).toBe("allow-scripts");
    expect(directive("sandbox")).toBe("sandbox allow-scripts");
    expect(MERMAID_FRAME_CSP).not.toContain("allow-same-origin");
  });

  test("the shell loads only the runtime and has no inline script", () => {
    const scripts = [...MERMAID_FRAME_SHELL.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)];
    expect(scripts).toHaveLength(1);
    expect(scripts[0][1].trim()).toBe(`nonce="${NONCE}" src="${MERMAID_RUNTIME_PATH}"`);
    expect(scripts[0][2]).toBe("");
    expect(MERMAID_FRAME_SHELL).not.toMatch(/https?:\/\/|<link|<img|url\(/i);
  });
});

describe("render requests the frame accepts", () => {
  const good = { type: "whirl-mermaid-render", id: 3, code: "flowchart LR\nA-->B", dark: true };

  test("a well-formed request", () => {
    expect(readRenderRequest(good)).toEqual(good);
  });

  test("anything else is ignored", () => {
    for (const bad of [
      null,
      "flowchart LR",
      [good],
      { ...good, type: "whirl-artifact-mount" },
      { ...good, id: -1 },
      { ...good, id: 1.5 },
      { ...good, id: "3" },
      { ...good, code: 42 },
      { ...good, code: "   " },
      { ...good, code: "a".repeat(MAX_MERMAID_SOURCE + 1) },
      { ...good, dark: "yes" },
    ]) {
      expect(readRenderRequest(bad)).toBeNull();
    }
  });
});

describe("messages the page accepts from the frame", () => {
  test("ready and results", () => {
    expect(readFrameMessage({ type: "whirl-mermaid-ready" })).toEqual({ type: "whirl-mermaid-ready" });
    expect(readFrameMessage({ type: "whirl-mermaid-result", id: 0, svg: null })).toEqual({
      type: "whirl-mermaid-result",
      id: 0,
      svg: null,
    });
    const svg = '<svg id="whirl-v2-mermaid-0" viewBox="0 0 1 1"></svg>';
    expect(readFrameMessage({ type: "whirl-mermaid-result", id: 0, svg })).toEqual({
      type: "whirl-mermaid-result",
      id: 0,
      svg,
    });
  });

  test("a result that isn't an SVG, or has no valid id, is dropped", () => {
    for (const bad of [
      { type: "whirl-mermaid-result", id: 0, svg: "<img src=x>" },
      { type: "whirl-mermaid-result", id: 0, svg: 7 },
      { type: "whirl-mermaid-result", id: "0", svg: null },
      { type: "whirl-mermaid-result", svg: null },
      { type: "whirl-artifact-height", height: 10 },
      undefined,
    ]) {
      expect(readFrameMessage(bad)).toBeNull();
    }
  });
});

describe("the renderer inside the frame", () => {
  function fakeMermaid(opts: { valid?: boolean; throws?: boolean } = {}) {
    const calls: string[] = [];
    const configs: Record<string, unknown>[] = [];
    let active = 0;
    let overlapped = false;
    const mermaid: MermaidLike = {
      initialize(config) {
        configs.push(config);
      },
      async parse() {
        return opts.valid ?? true;
      },
      async render(id) {
        active += 1;
        if (active > 1) overlapped = true;
        await new Promise((resolve) => setTimeout(resolve, 5));
        active -= 1;
        calls.push(id);
        if (opts.throws) throw new Error("boom");
        return { svg: `<svg id="${id}"></svg>` };
      },
    };
    return { mermaid, calls, configs, overlapped: () => overlapped };
  }
  const config = { sanitize: MERMAID_SANITIZE, secure: MERMAID_SECURE_KEYS };
  const request = (id: number, dark = false) => ({ type: "whirl-mermaid-render" as const, id, code: "flowchart LR\nA-->B", dark });

  test("strict mode, our sanitizer and secure keys, theme per request, id from the page", async () => {
    const fake = fakeMermaid();
    const render = createFrameRenderer(fake.mermaid, config);
    expect(await render(request(7, true))).toBe(`<svg id="${mermaidSvgId(7)}"></svg>`);
    expect(fake.configs[0]).toMatchObject({
      securityLevel: "strict",
      dompurifyConfig: MERMAID_SANITIZE,
      secure: MERMAID_SECURE_KEYS,
      theme: "dark",
    });
  });

  test("one render at a time, in order", async () => {
    const fake = fakeMermaid();
    const render = createFrameRenderer(fake.mermaid, config);
    await Promise.all([render(request(1)), render(request(2)), render(request(3))]);
    expect(fake.calls).toEqual([mermaidSvgId(1), mermaidSvgId(2), mermaidSvgId(3)]);
    expect(fake.overlapped()).toBe(false);
  });

  test("a drawing is described before the next one starts", async () => {
    const fake = fakeMermaid();
    const order: string[] = [];
    const render = createFrameRenderer(fake.mermaid, {
      ...config,
      describe: async (svg, code) => {
        await new Promise((resolve) => setTimeout(resolve, 5));
        order.push(`${fake.calls.length} drawn, ${code.length > 0}`);
        return svg.replace("<svg", '<svg role="img"');
      },
    });
    const [first] = await Promise.all([render(request(1)), render(request(2))]);
    expect(first).toBe(`<svg role="img" id="${mermaidSvgId(1)}"></svg>`);
    expect(order).toEqual(["1 drawn, true", "2 drawn, true"]);
  });

  test("a diagram that doesn't parse or throws answers null and cleans up", async () => {
    expect(await createFrameRenderer(fakeMermaid({ valid: false }).mermaid, config)(request(1))).toBeNull();
    const cleaned: string[] = [];
    const render = createFrameRenderer(fakeMermaid({ throws: true }).mermaid, {
      ...config,
      cleanup: (id) => cleaned.push(id),
    });
    expect(await render(request(4))).toBeNull();
    expect(cleaned).toEqual([mermaidSvgId(4)]);
  });
});
