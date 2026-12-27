// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { expect, test } from "bun:test";

import { artifactFrameConnections } from "@/lib/artifact-frame-csp";
import { ARTIFACT_IFRAME_SANDBOX } from "@/lib/html-frame";
import { GET } from "./route";

test("only the app embeds a React artifact, and it is sandboxed on its own too", () => {
  const response = GET(new Request("https://ai.fes.directory/artifact-frame"));
  const rules = response.headers.get("content-security-policy")?.split("; ");
  expect(rules).toContain("frame-ancestors 'self'");
  expect(rules).toContain(`sandbox ${ARTIFACT_IFRAME_SANDBOX}`);
});

test("a React artifact connects only to the app and the images we store", () => {
  expect(artifactFrameConnections("https://ai.fes.directory", "https://stored.convex.cloud")).toBe(
    '(response-origin "https://ai.fes.directory" "https://stored.convex.cloud" "mailto:*" "tel:*")',
  );
  const response = GET(new Request("https://ai.fes.directory/artifact-frame"));
  expect(response.headers.get("connection-allowlist")).toStartWith("(response-origin ");
});
