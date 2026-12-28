import { afterEach, expect, spyOn, test } from "bun:test";

import { mcpCallTool } from "../convex/inference/mcp";
import { describeMcpFailure, isAuthFailure } from "../convex/inference/mcpDiagnostics";

// Everyone's calls to Composio's apps share one monthly allowance. Once it is
// used up, the chat says that, and not that the person's app is broken. The
// answers are the ones in Composio's own tests (github.com/ComposioHQ/composio,
// tools.execute.wallet.cmd.test.ts).

const PLAIN = "FES AI has used up its calls to connected apps for this month.";
const refusal = (code: number, slug: string, message: string) => ({
  error: { message, code, slug, status: 402, request_id: "req_1", suggested_fix: "" },
});
const REFUSALS = [
  refusal(
    5509,
    "Metering_FreeAllowanceExhausted",
    "You have reached the free tool call limit for the Hobby plan. Please upgrade your plan.",
  ),
  refusal(5510, "Metering_SpendLimitReached", "Your organization reached an enforced spend limit."),
];

let restore: (() => void) | undefined;
afterEach(() => restore?.());

const COMPOSIO = "https://backend.composio.dev/tool_router/trs_1/mcp";

function callWith(answer: { status?: number; body: unknown }, url = COMPOSIO) {
  const mock = spyOn(globalThis, "fetch").mockImplementation((async (_url: unknown, init?: RequestInit) => {
    const { method, id } = JSON.parse(String(init?.body ?? "{}"));
    if (method !== "tools/call") {
      return Response.json({ jsonrpc: "2.0", id, result: { protocolVersion: "2025-06-18" } });
    }
    return answer.status
      ? Response.json(answer.body, { status: answer.status })
      : Response.json({ jsonrpc: "2.0", id, ...(answer.body as object) });
  }) as typeof fetch);
  restore = () => mock.mockRestore();
  return mcpCallTool(url, [], "ACME_LIST_JOBS", {});
}

const text = (value: unknown) => ({ content: [{ type: "text", text: JSON.stringify(value) }] });

test.each(REFUSALS)("the chat says so when the call itself is refused: %j", async (body) => {
  await expect(callWith({ status: 402, body })).rejects.toThrow(PLAIN);
});

test.each(REFUSALS)("and when the refusal comes back as the tool's result: %j", async (body) => {
  for (const result of [
    { isError: true, ...text(body) },
    text({ successful: false, data: {}, error: JSON.stringify(body) }),
  ]) {
    const { failure, isError } = await callWith({ body: { result } });
    expect(isError).toBe(true);
    expect(failure!.reason).toBe(PLAIN);
    expect(failure!.retry).toMatchObject({ safe: false });
    expect(failure!.retry.guidance).toContain("isn't their account");
    // The person's sign-in is fine, so their app isn't marked as signed out.
    expect(isAuthFailure(failure!)).toBe(false);
    expect(describeMcpFailure(failure!, { credential: "sign-in", ownUrl: false })).toBe(PLAIN);
    restore?.();
  }
});

test("a person's own server speaks for itself, even in the same words", async () => {
  const own = "https://mcp.acme.test/mcp";
  const words = "You reached the free tool call limit on Acme.";
  const refused = { error: { code: 402, message: words } };
  await expect(callWith({ status: 402, body: refused }, own)).rejects.toThrow(words);
  restore?.();
  await expect(callWith({ body: { error: { code: -32000, message: words } } }, own)).rejects.toThrow(words);
  restore?.();
  const { failure } = await callWith({ body: { result: { isError: true, ...text(refused) } } }, own);
  expect(failure!.reason).not.toBe(PLAIN);
});

test("an app that wants to be paid is another matter", async () => {
  const body = { error: { code: 402, message: "Your Acme plan doesn't include the API." } };
  await expect(callWith({ status: 402, body })).rejects.toThrow("Your Acme plan doesn't include the API.");
});

test("a result that mentions it is just a result", async () => {
  const mail = { successful: true, data: { body: "Metering_FreeAllowanceExhausted" } };
  expect((await callWith({ body: { result: text(mail) } })).isError).toBe(false);
});
