import { expect, test } from "bun:test";

import {
  diagnosticFromHttpResponse,
  formatMcpFailureDiagnostic,
} from "../convex/inference/mcpDiagnostics";
import { joinScopes, missingPermission } from "../convex/inference/missingPermission";

/* A server can refuse a request because the sign-in lacks a permission, and
   name it in the `WWW-Authenticate` header (RFC 6750, section 3.1). */

const said = (header: string) => missingPermission(new Headers({ "WWW-Authenticate": header }));

test("the example in the MCP spec", () => {
  const header =
    'Bearer error="insufficient_scope", scope="files:write", resource_metadata="https://mcp.example.com/.well-known/oauth-protected-resource", error_description="File write permission required for this operation"';
  expect(said(header)).toEqual({
    scope: "files:write",
    reason: "File write permission required for this operation",
  });
});

test.each([
  ["without quotes", "Bearer error=insufficient_scope, scope=files:write", "files:write"],
  ["in capitals", 'BEARER Error="insufficient_scope",Scope="files:write"', "files:write"],
  ["after another scheme", 'Basic realm="files", Bearer scope="a b", error="insufficient_scope"', "a b"],
  ["without naming it", 'Bearer error="insufficient_scope"', ""],
  ["with names nothing could ask for", 'Bearer error="insufficient_scope", scope="ok caf\u00e9 a\\\\b  ok"', "ok"],
])("a missing permission, %s", (_label, header, scope) => {
  expect(said(header)?.scope).toBe(scope);
});

test("quotes inside the reason don't end it", () => {
  const header = String.raw`Bearer error_description="Needs \"scope=\", or error=\"none\"", error="insufficient_scope", scope="a b"`;
  expect(said(header)).toEqual({ scope: "a b", reason: 'Needs "scope=", or error="none"' });
});

test.each([
  ["no header", ""],
  ["a token that ran out", 'Bearer error="invalid_token", scope="files:read"'],
  ["a first request", 'Bearer scope="files:read"'],
  ["another parameter by that name", 'Bearer my_error="insufficient_scope", x-error="insufficient_scope"'],
])("not a missing permission: %s", (_label, header) => {
  expect(said(header)).toBeUndefined();
});

test("a header made to be slow to read isn't", () => {
  const started = performance.now();
  for (const piece of ["a", " ", "a=", 'a="', "\\", '"', "a ", "=,"]) said(piece.repeat(200_000 / piece.length));
  expect(performance.now() - started).toBeLessThan(500);
});

test("lists of permissions become one, the first ones first and each name once", () => {
  expect(joinScopes("write read", undefined, "", "read admin")).toBe("write read admin");
});

test("a list without an end is cut between two names", () => {
  const names = Array.from({ length: 3_000 }, (_, number) => `permission-${number}`);
  const joined = joinScopes("write", names.join(" ")).split(" ");
  expect(joined.join(" ").length).toBeLessThanOrEqual(16_000);
  expect(joined).toEqual(["write", ...names.slice(0, joined.length - 1)]);
});

const refusal = (headers: Record<string, string>, body = "Forbidden") =>
  diagnosticFromHttpResponse("find_assets", new Response(body, { status: 403, headers }));

test("the model reads the server's own words, and what to tell the person", async () => {
  const failure = await refusal(
    { "WWW-Authenticate": 'Bearer error="insufficient_scope", scope="a b"' },
    JSON.stringify({ error: "insufficient_scope", error_description: "This needs the b scope" }),
  );
  expect(failure).toMatchObject({
    status: 403,
    code: "MISSING_PERMISSION",
    reason: "This needs the b scope",
    missingScope: "a b",
    retry: { safe: false, guidance: expect.stringContaining("Integrations page") },
  });
  // Up to hundreds of names, which are only for the next sign-in.
  expect(formatMcpFailureDiagnostic(failure)).not.toContain("missingScope");
});

test.each([
  ["the header's reason", 'Bearer error="insufficient_scope", error_description="Ask for b"', "Ask for b"],
  ["the names", 'Bearer error="insufficient_scope", scope="a b"', "It needs a permission the user's sign-in or key doesn't have: a b"],
  ["that much", 'Bearer error="insufficient_scope"', "It needs a permission the user's sign-in or key doesn't have."],
])("a refusal without a message gives the model %s", async (_label, header, reason) => {
  expect((await refusal({ "WWW-Authenticate": header })).reason).toBe(reason);
});

test("any other refusal reads as it did", async () => {
  const failure = await refusal({ "WWW-Authenticate": 'Bearer error="invalid_token"' });
  expect(failure.reason).toBe("find_assets was rejected with HTTP 403.");
  expect(failure).not.toHaveProperty("missingScope");
  expect(failure).not.toHaveProperty("code");
});
