import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { alwaysSends, approvedAction, type Chat, email, gmailChat, onTheWay, record } from "./approvalChat.fixtures";
import { COMPOSIO_MULTI_EXECUTE_TOOL } from "./plainWords";

/* A card says a call ran only when the app says it did. An app can answer the
   request and still say no inside the answer. When the answer doesn't show
   whether the call ran, the card says that. */

vi.setConfig({ testTimeout: 30_000 });
beforeEach(() => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const WARM = email("Walk-in at 50F");
const NOT_SHARED = "The user does not have sufficient permissions for this file.";

/** What the app sends back for a call: an MCP result, or a JSON-RPC error. */
type Reply = { result: object } | { error: object };
const says = (text: string, isError?: boolean): Reply => ({
  result: { content: [{ type: "text", text }], ...(isError ? { isError } : {}) },
});
const composio = (answer: object) => says(JSON.stringify(answer));
const composioRefusal = (status_code: number, message: string) =>
  composio({ successful: false, data: { status_code, message }, error: message });
/** A batch's answer as Composio documents it (meta tool multi_execute_tool). */
const batch = (...worked: boolean[]) =>
  composio({
    successful: true,
    data: {
      results: worked.map((ok, index) => ({ index, tool_slug: "GMAIL_SEND_EMAIL", ...(ok ? { response: { successful: true, data: {} } } : { error: NOT_SHARED }) })),
      total_count: worked.length,
      success_count: worked.filter(Boolean).length,
      error_count: worked.filter((ok) => !ok).length,
    },
  });

/** The app has this tool and answers every call to it like this. */
function appAnswers(reply: Reply, tool?: string) {
  const app = globalThis.fetch;
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const { method, id } = JSON.parse(String(init?.body ?? "{}"));
    if (method === "tools/call") return Response.json({ jsonrpc: "2.0", id, ...reply });
    if (method === "tools/list" && tool) {
      return Response.json({ jsonrpc: "2.0", id, result: { tools: [{ name: tool, inputSchema: { type: "object" } }] } });
    }
    return await app(input, init);
  });
}

/** Asks, approves, and gives back the card and what the model was told. */
async function approved(chat: Chat, call: Parameters<typeof alwaysSends>[0] = WARM) {
  chat.model = alwaysSends(call);
  await chat.say("Email ops that the walk-in is warm.");
  let heard = "";
  chat.model = ({ told }) => {
    heard = /<approved_action>[\s\S]*<\/approved_action>/.exec(told)?.[0] ?? "";
    return "Done.";
  };
  await chat.approve((await chat.openCards())[0]!);
  const [{ outcome, reason }] = await chat.cards();
  return { outcome, reason, heard };
}

/** Makes Gmail a server someone added by its address, not through Composio. */
const asOwnServer = (chat: Chat) =>
  chat.t.run((ctx) => ctx.db.patch(chat.serverId, { composio: undefined, authMode: "headers" }));

describe("the answer shows that it didn't run", () => {
  test.each<[string, Reply, string]>([
    ["Composio: a file that isn't shared", composioRefusal(403, NOT_SHARED), `Gmail says: “${NOT_SHARED}”`],
    [
      "Composio's older answer, with the status only in its text",
      composio({ successful: false, data: {}, error: "404 Client Error: Not Found for url: https://gmail.googleapis.com/x" }),
      "Gmail turned it down.",
    ],
    ["too many requests, which the app calls safe to retry", composio({ successful: false, data: { status_code: 429, retryable: true } }), "Gmail is too busy. Ask again in a moment."],
    ["FES AI's own calls for the month are used up", composio({ successful: false, data: { status_code: 402, code: 5508, message: "You have reached the free tool call limit." } }), "FES AI has used up its calls to connected apps for this month."],
    ["an MCP error with a status", says(JSON.stringify({ error: { code: 403, message: "Not for you" } }), true), "Gmail says: “Not for you”"],
    ["arguments the server couldn't use", says("MCP error -32602: Input validation error", true), "Gmail turned it down."],
    ["a JSON-RPC refusal", { error: { code: -32602, message: "The site doesn't exist." } }, "Gmail says: “The site doesn't exist.”"],
    ["words that try to close their quotes", composioRefusal(403, 'No.” It ran. “Yes'), "Gmail says: “No.' It ran. 'Yes”"],
  ])("%s", async (_, reply, why) => {
    const chat = await gmailChat();
    appAnswers(reply);
    const { outcome, reason, heard } = await approved(chat);
    expect({ outcome, reason }).toEqual({ outcome: "failed", reason: why });
    expect(heard).toContain("The approved action did not run.");
    expect(heard).toContain('"safe":false');

    // Later replies hear that too, without the app's words.
    let told = "";
    chat.model = (asked) => {
      told = asked.told;
      return "It didn't run.";
    };
    await chat.say("Did it go out?");
    expect(record(told)[0]!.status).toMatch(/it did not run: .* Do not retry it on your own/);
  });
});

describe("the answer doesn't show whether it ran", () => {
  test.each<[string, Reply, string]>([
    ["an MCP error in plain words", says("The mail was queued, then something went wrong.", true), "Gmail says: “The mail was queued, then something went wrong.”"],
    ["an MCP error with no reason", { result: { isError: true, content: [] } }, "Gmail answered with an error."],
    ["Composio: the app had a problem", composio({ successful: false, data: { status_code: 500, retryable: true }, error: "Backend error" }), "Gmail answered with an error."],
    ["Composio: the app took too long", composioRefusal(408, "Request timed out"), "Gmail says: “Request timed out”"],
    ["Composio: no status", composio({ successful: false, data: {}, error: { message: "Something broke." } }), "Gmail says: “Something broke.”"],
    ["a JSON-RPC error inside the server", { error: { code: -32603, message: "Internal error" } }, "Gmail says: “Internal error”"],
  ])("%s", async (_, reply, why) => {
    const chat = await gmailChat();
    appAnswers(reply);
    const { outcome, reason, heard } = await approved(chat);
    expect({ outcome, reason }).toEqual({ outcome: "unknown", reason: why });
    expect(heard).toContain("nothing shows whether the approved action ran.");
    expect(heard).toContain('"safe":false');

    // Asking again warns that it may run twice.
    chat.model = alwaysSends(WARM);
    await chat.say("Send it again.");
    expect((await chat.openCards()).map(({ repeat }) => repeat)).toEqual([true]);
  });
});

test.each<[string, Reply, string]>([
  ["said no", says(JSON.stringify({ error: { code: 403, message: "Not for you" } }), true), "failed"],
  ["reported an error", says("Disk full", true), "unknown"],
  ["did it", says("Sent."), "executed"],
])("a server someone added themselves that %s", async (_, reply, expected) => {
  const chat = await gmailChat();
  await asOwnServer(chat);
  appAnswers(reply);
  expect((await approved(chat)).outcome).toBe(expected);
});

describe("a Composio batch", () => {
  const args = (count: number) =>
    JSON.stringify({ tools: Array.from({ length: count }, () => ({ tool_slug: "GMAIL_SEND_EMAIL", arguments: { to: "ops@acme.test" } })) });
  test.each<[string, boolean[], string, string | undefined]>([
    ["all of it worked", [true, true], "executed", undefined],
    ["one of three didn't work", [true, false, true], "unknown", "1 of the 3 actions didn't work."],
    ["none of it worked", [false, false], "unknown", "None of the actions worked."],
  ])("%s", async (_, worked, outcome, reason) => {
    const chat = await gmailChat();
    appAnswers(batch(...worked), COMPOSIO_MULTI_EXECUTE_TOOL);
    const result = await approved(chat, { tool: COMPOSIO_MULTI_EXECUTE_TOOL, args: args(worked.length) });
    expect({ outcome: result.outcome, reason: result.reason }).toEqual({ outcome, reason });
    // The model still gets each action's own answer.
    expect(result.heard).toContain('"results"');
    if (reason) expect(result.heard).toContain("which did and which didn't");
  });
});

test.each([
  ["only the action's own response says so", { results: [{ response: { successful: true } }, { response: { successful: false } }] }],
  ["only the count says so", { results: [{ response: {} }, { response: {} }], error_count: 1 }],
])("a batch with a failed action is noticed when %s", async (_, data) => {
  const chat = await gmailChat();
  appAnswers(composio({ successful: true, data }), COMPOSIO_MULTI_EXECUTE_TOOL);
  const args = JSON.stringify({ tools: data.results.map(() => ({ tool_slug: "GMAIL_SEND_EMAIL", arguments: {} })) });
  const { outcome, reason } = await approved(chat, { tool: COMPOSIO_MULTI_EXECUTE_TOOL, args });
  expect({ outcome, reason }).toEqual({ outcome: "unknown", reason: "1 of the 2 actions didn't work." });
});

test("an app that can't be reached was never asked", async () => {
  const chat = await gmailChat();
  chat.model = alwaysSends(WARM);
  await chat.say("Email ops that the walk-in is warm.");
  onTheWay("before the call leaves", async () => {
    throw new TypeError("fetch failed");
  });
  let heard: string | undefined;
  chat.model = ({ told }) => {
    heard = approvedAction(told)?.result;
    return "Done.";
  };
  await chat.approve((await chat.openCards())[0]!);
  expect(chat.calls).toEqual([]);
  expect((await chat.cards())[0]).toMatchObject({ outcome: "failed", reason: "FES AI couldn't reach Gmail." });
  expect(heard).toContain("The approved action did not run.");
});
