// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { afterEach, describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { ARTIFACT_IFRAME_SANDBOX, buildSandboxedPreviewPage, buildStandaloneHtmlDoc } from "./html-frame";
import { openHtmlArtifactInNewTab } from "./html-export";

/* Generated HTML only ever runs in the artifact sandbox. The new-tab
   fallback for artifacts with no share link (incognito chats, legacy rows)
   must not render the artifact in a page of its own: a blob URL carries the
   app's origin. */

const HOSTILE = `<h1>Hi</h1><script>parent.document.cookie</script>"' ><iframe sandbox="allow-same-origin allow-scripts" src="x"></iframe>`;

function decodeAttribute(value: string): string {
  return value
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

function assertWrapper(page: string, html: string, title: string) {
  // One real iframe and no markup of the artifact's own at page level.
  expect(page.match(/<iframe\b/g)).toHaveLength(1);
  expect(page).not.toMatch(/<script\b/i);
  const sandboxes = [...page.matchAll(/\ssandbox="([^"]*)"/g)].map((m) => m[1]);
  expect(sandboxes).toEqual([ARTIFACT_IFRAME_SANDBOX]);
  // allow-same-origin appears nowhere unescaped.
  expect(page.replace(/srcdoc="[^"]*"/, "")).not.toContain("allow-same-origin");
  const srcdoc = page.match(/\ssrcdoc="([^"]*)"/)?.[1];
  expect(srcdoc).toBeDefined();
  expect(decodeAttribute(srcdoc!)).toBe(buildStandaloneHtmlDoc(html, title, { dark: false }));
}

describe("the artifact sandbox", () => {
  test("never includes allow-same-origin", () => {
    expect(ARTIFACT_IFRAME_SANDBOX.split(/\s+/).sort()).toEqual(["allow-pointer-lock", "allow-scripts"]);
  });

  test("no iframe in the app grants allow-same-origin", () => {
    const appRoot = fileURLToPath(new URL("..", import.meta.url));
    const roots = ["components", "lib", "app"].map((dir) => join(appRoot, dir));
    const offenders: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const path = join(dir, name);
        if (name === "node_modules") continue;
        if (statSync(path).isDirectory()) walk(path);
        else if (/\.(tsx?)$/.test(name) && !name.endsWith(".test.ts")) {
          const source = readFileSync(path, "utf8");
          if (/sandbox\s*[=:]\s*\{?\s*["'`][^"'`]*allow-same-origin/.test(source)) offenders.push(path);
        }
      }
    };
    roots.forEach(walk);
    expect(offenders).toEqual([]);
  });
});

/* Visual HTML reads opt in with sandboxedPreview: true. Without it (a tab
   from before this build) the server withholds HTML that has no usable
   link, because that old UI opened it as a raw page with the app's origin. */
describe("visual HTML reads", () => {
  test("every app call of a visual HTML query passes sandboxedPreview: true", () => {
    const appRoot = fileURLToPath(new URL("..", import.meta.url));
    const calls: Array<[string, boolean]> = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const path = join(dir, name);
        if (name === "node_modules") continue;
        if (statSync(path).isDirectory()) walk(path);
        else if (/\.(tsx?)$/.test(name) && !/\.test\.tsx?$/.test(name)) {
          const source = readFileSync(path, "utf8");
          const pattern = /api\.(html\.getHtmlArtifact|threads\.getThreadArtifacts|threads\.getSharedThread)\b/g;
          for (const match of source.matchAll(pattern)) {
            // The call's own arguments, comments removed, up to its close paren.
            const window = source
              .slice(match.index, match.index + 600)
              .replace(/\/\*[\s\S]*?\*\//g, "")
              .replace(/\/\/[^\n]*/g, "");
            const close = window.indexOf(")");
            calls.push([`${path}:${match[1]}`, /sandboxedPreview:\s*true/.test(window.slice(0, close < 0 ? window.length : close))]);
          }
        }
      }
    };
    ["components", "lib", "app"].forEach((dir) => walk(join(appRoot, dir)));
    // live-artifacts, files menu, shared thread, shared transcript, raw.md.
    expect(calls.length).toBeGreaterThanOrEqual(5);
    expect(calls.filter(([, ok]) => !ok).map(([where]) => where)).toEqual([]);
  });
});

describe("the no-link new-tab fallback", () => {
  const realWindow = (globalThis as Record<string, unknown>).window;
  const realCreate = URL.createObjectURL;
  afterEach(() => {
    (globalThis as Record<string, unknown>).window = realWindow;
    URL.createObjectURL = realCreate;
  });

  test("the wrapper page runs the artifact only in the sandboxed iframe, even a hostile one", () => {
    assertWrapper(buildSandboxedPreviewPage(HOSTILE, `Title "x" <b>`, { dark: false }), HOSTILE, `Title "x" <b>`);
  });

  test("opening without a share token opens the wrapper, never the raw document", async () => {
    const opened: string[] = [];
    const blobs: Blob[] = [];
    (globalThis as Record<string, unknown>).window = {
      open: (url: string) => opened.push(url),
      location: { origin: "https://app.test" },
    };
    URL.createObjectURL = ((blob: Blob) => {
      blobs.push(blob);
      return "blob:https://app.test/1";
    }) as typeof URL.createObjectURL;
    for (const shortId of [undefined, null, ""]) {
      openHtmlArtifactInNewTab("Chart", HOSTILE, shortId);
    }
    expect(opened).toEqual(["blob:https://app.test/1", "blob:https://app.test/1", "blob:https://app.test/1"]);
    for (const blob of blobs) assertWrapper(await blob.text(), HOSTILE, "Chart");
  });

  test("with a share token it opens the share page and builds no blob", () => {
    const opened: string[] = [];
    let created = 0;
    (globalThis as Record<string, unknown>).window = {
      open: (url: string) => opened.push(url),
      location: { origin: "https://app.test" },
    };
    URL.createObjectURL = (() => {
      created += 1;
      return "blob:x";
    }) as typeof URL.createObjectURL;
    openHtmlArtifactInNewTab("Chart", HOSTILE, "abc123");
    expect(opened).toEqual(["https://app.test/visual/abc123"]);
    expect(created).toBe(0);
  });
});
