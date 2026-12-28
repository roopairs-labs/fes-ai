import { afterEach, expect, spyOn, test } from "bun:test";

import { mcpCallTool } from "../convex/inference/mcp";
import {
  createMcpFailureDiagnostic,
  describeMcpFailure,
  explainMissingPermission,
  isAuthFailure,
} from "../convex/inference/mcpDiagnostics";

// A tool that needs a permission the person didn't give says so in plain words,
// and doesn't mark the whole app as signed out.

const PLAIN = "FES AI wasn't given the permission this needs in this app.";
const GOOGLE_REFUSAL = {
  error: {
    code: 403,
    message: "Request had insufficient authentication scopes.",
    status: "PERMISSION_DENIED",
    details: [{ reason: "ACCESS_TOKEN_SCOPE_INSUFFICIENT" }],
  },
};

let restore: (() => void) | undefined;
afterEach(() => restore?.());

/** Runs one tool against a server that answers tools/call with this. */
function callWith(answer: { status?: number; body: unknown }) {
  const mock = spyOn(globalThis, "fetch").mockImplementation((async (
    _url: unknown,
    init?: RequestInit,
  ) => {
    const { method, id } = JSON.parse(String(init?.body ?? "{}"));
    if (method === "tools/call") {
      return Response.json(
        answer.status ? answer.body : { jsonrpc: "2.0", id, ...(answer.body as object) },
        { status: answer.status ?? 200 },
      );
    }
    return Response.json({ jsonrpc: "2.0", id, result: { protocolVersion: "2025-06-18" } });
  }) as typeof fetch);
  restore = () => mock.mockRestore();
  return mcpCallTool("https://example.com/mcp", [], "GMAIL_SEND_EMAIL", {});
}

const text = (value: unknown) => ({ content: [{ type: "text", text: JSON.stringify(value) }] });

test.each([
  ["as an MCP error", { result: { isError: true, ...text(GOOGLE_REFUSAL) } }],
  [
    "as Composio's unsuccessful result",
    { result: text({ successful: false, data: {}, error: JSON.stringify(GOOGLE_REFUSAL) }) },
  ],
])("a refused permission is explained when it comes %s", async (_, body) => {
  const result = await callWith({ body });
  expect(result.isError).toBe(true);
  expect(result.failure).toMatchObject({ code: "MISSING_PERMISSION", reason: PLAIN });
  expect(result.failure!.retry.guidance).toContain("Sign in again");
  expect(isAuthFailure(result.failure!)).toBe(false);
});

test("and when it comes as an HTTP 403 or a JSON-RPC error", async () => {
  await expect(callWith({ status: 403, body: GOOGLE_REFUSAL })).rejects.toThrow(PLAIN);
  restore?.();
  await expect(callWith({ body: { error: GOOGLE_REFUSAL.error } })).rejects.toThrow(PLAIN);
});

test.each([
  "Request had insufficient authentication scopes.",
  "Insufficient Permission",
  "insufficient_scope",
  "ErrorAccessDenied: Access is denied. Check credentials and try again.",
])("%s means a missing permission", (reason) => {
  const failure = explainMissingPermission(
    createMcpFailureDiagnostic({ operation: "tool", status: 403, reason }),
  );
  expect(describeMcpFailure(failure, { credential: "sign-in", ownUrl: false })).toBe(PLAIN);
});

test.each([
  ["a file they can't open", "insufficientFilePermissions: The user does not have sufficient permissions for this file."],
  ["an expired sign-in", "Invalid Credentials"],
])("%s stays what it was", (_, reason) => {
  const failure = createMcpFailureDiagnostic({ operation: "tool", status: 403, reason });
  expect(explainMissingPermission(failure)).toBe(failure);
});

test("one item the app refused doesn't hide the answer about the others", async () => {
  const answer = {
    successful: true,
    data: {
      results: [
        { id: "a", successful: true, moved: true },
        { id: "b", successful: false, error: "ErrorAccessDenied" },
      ],
    },
  };
  const result = await callWith({ body: { result: text(answer) } });
  expect(result.isError).toBe(false);
  expect(JSON.parse(result.text)).toEqual(answer);
});

test("mail that talks about permissions is just mail", async () => {
  const result = await callWith({
    body: { result: text({ successful: true, data: { body: "insufficient authentication scopes" } }) },
  });
  expect(result.isError).toBe(false);
});
