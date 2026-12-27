import type { Node } from "./graph";

const NEXT_FILE = /^apps\/v2\/app\/(?:.*\/)?(?:page|layout|template|route|error|global-error|not-found|loading|default|manifest|robots|sitemap|icon|apple-icon|opengraph-image|twitter-image)\.tsx?$/;

const ENTRY_FILES = new Set([
  "apps/v2/proxy.ts",
  "apps/v2/instrumentation.ts",
  "apps/v2/instrumentation-client.ts",
  "apps/v2/next.config.ts",
  "apps/v2/eslint.config.mjs",
  "apps/v2/postcss.config.mjs",
  "apps/v2/artifact-runtime/index.tsx",
  "apps/v2/mermaid-runtime/frame.ts",
  "apps/console/src/main.tsx",
  "apps/console/vite.config.ts",
  "packages/backend/vitest.config.ts",
  "packages/backend/convex/http.ts",
  "packages/backend/convex/crons.ts",
  "packages/backend/convex/schema.ts",
  "packages/backend/convex/auth.config.ts",
  "packages/backend/convex/convex.config.ts",
]);

export const isTestFile = (file: string) =>
  /\.test\.tsx?$/.test(file) || /^packages\/(backend\/tests|connectors\/test)\//.test(file) || file.startsWith("apps/v2/test/");

export const isToolFile = (file: string) => /^(scripts|apps\/v2\/scripts|packages\/(backend|connectors)\/scripts)\//.test(file);

/** A deployed Convex function is an endpoint, so it is a root whether or not the repo calls it. */
export function isProdRoot(node: Node) {
  if (isTestFile(node.file) || isToolFile(node.file)) return false;
  if (node.convex) return true;
  return (ENTRY_FILES.has(node.file) || NEXT_FILE.test(node.file)) && (node.exported || node.name === "<side effects>");
}
