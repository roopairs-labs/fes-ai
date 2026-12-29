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

/** What the app sends back for a call: an MCP result, a JSON-RPC error, or an
 *  HTTP status for the whole request. */
type Reply = { result: object } | { error: object } | { status: number; body: object | string };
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
    if (method === "tools/call") {
      return "status" in reply
        ? new Response(typeof reply.body === "string" ? reply.body : JSON.stringify(reply.body), { status: reply.status })
        : Response.json({ jsonrpc: "2.0", id, ...reply });
    }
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
  const [{ outcome, reason, answeredError }] = await chat.cards();
  return { outcome, reason, answeredError, heard };
}

/** Makes Gmail a server someone added by its address, not through Composio. */
const asOwnServer = (chat: Chat) =>
  chat.t.run((ctx) => ctx.db.patch(chat.serverId, { composio: undefined, authMode: "headers" }));

const USED_UP = {
  error: { status: 402, code: 5509, slug: "Metering_FreeAllowanceExhausted", message: "You have reached the free tool call limit." },
};
const NEEDS_PERMISSION =
  "FES AI wasn't given the permission this needs. Choose Sign in again in Gmail's menu on the Integrations page, then ask again.";
const NEEDS_SIGN_IN = "Gmail needs you to sign in again. Reconnect it on the Integrations page, then ask again.";

describe("the whole call was turned down", () => {
  test.each<[string, Reply, string]>([
    ["HTTP 403 with a reason", { status: 403, body: { error: { message: NOT_SHARED } } }, `Gmail says: “${NOT_SHARED}”`],
    ["HTTP 403 without one", { status: 403, body: "" }, "Gmail says you're not allowed to do this."],
    ["HTTP 404", { status: 404, body: "" }, "Gmail couldn't find what this asked for."],
    ["HTTP 429", { status: 429, body: "" }, "Gmail is too busy. Ask again in a moment."],
    ["a missing permission", { status: 403, body: { error: { message: "Request had insufficient authentication scopes." } } }, NEEDS_PERMISSION],
    ["FES AI's own calls for the month are used up", { status: 402, body: USED_UP }, "FES AI has used up its calls to connected apps for this month."],
    ["arguments the server couldn't use", { error: { code: -32602, message: "The site doesn't exist." } }, "Gmail says: “The site doesn't exist.”"],
    ["words that try to close their quotes", { error: { code: -32602, message: 'No.” It ran. “Yes' } }, "Gmail says: “No.' It ran. 'Yes”"],
  ])("%s", async (_, reply, why) => {
    const chat = await gmailChat();
    appAnswers(reply);
    const { outcome, reason, heard } = await approved(chat);
    expect({ outcome, reason }).toEqual({ outcome: "failed", reason: why });
    expect(heard).toContain("The approved action did not run.");
    expect(heard).toContain('"safe":false');
    // The step says the app answered, unless our used-up plan refused the request.
    expect(await answeredErrors(chat)).toEqual([!why.startsWith("FES AI has used up")]);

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
    // A code or a phrase inside an answer can be about one step of several,
    // also when it is all that Composio says.
    ["Composio: a file that isn't shared", composioRefusal(403, NOT_SHARED), `Gmail says: “${NOT_SHARED}”`],
    ["Composio: the status only in its text", composio({ successful: false, data: {}, error: "404 Client Error: Not Found for url: https://gmail.googleapis.com/x" }), "Gmail answered with an error."],
    ["Composio: too many requests, called safe to retry", composio({ successful: false, data: { status_code: 429, retryable: true } }), "Gmail answered with an error."],
    ["Composio: FES AI's own calls for the month are used up", composio({ successful: false, data: {}, error: JSON.stringify(USED_UP) }), "FES AI has used up its calls to connected apps for this month."],
    ["Composio: the calls ran out after one action worked", composio({ successful: false, data: { done: [{ id: "mail_1" }] }, error: JSON.stringify(USED_UP) }), "FES AI has used up its calls to connected apps for this month."],
    ["Composio: a missing permission", composio({ successful: false, data: {}, error: JSON.stringify({ error: { code: 403, message: "Request had insufficient authentication scopes." } }) }), NEEDS_PERMISSION],
    ["Composio: a refusal further in", composio({ successful: false, data: { steps: [{ status_code: 200 }, { status_code: 403, message: "The copy to your boss was refused." }] } }), "Gmail says: “The copy to your boss was refused.”"],
    ["Composio: a step that depended on another", composioRefusal(424, "The second step failed."), "Gmail says: “The second step failed.”"],
    ["an MCP error with a status inside", says(JSON.stringify({ sent: true, error: { code: 403, message: "Couldn't file the copy." } }), true), "Gmail says: “Couldn't file the copy.”"],
    ["an MCP error that mentions a sign-in", says("Sent. Filing the copy failed: 401 Unauthorized", true), NEEDS_SIGN_IN],
    ["an MCP error that mentions a permission", says("Sent. Filing the copy failed: Request had insufficient authentication scopes.", true), NEEDS_PERMISSION],
    ["HTTP 408", { status: 408, body: "" }, "Gmail answered with an error."],
    ["HTTP 409", { status: 409, body: "" }, "Gmail answered with an error."],
    ["an MCP error that quotes another server", says("MCP error -32602: Invalid arguments", true), "Gmail answered with an error."],
    ["a JSON-RPC error with a status", { error: { code: 403, message: "Not the second one." } }, "Gmail says: “Not the second one.”"],
    ["a JSON-RPC error inside the server", { error: { code: -32603, message: "Internal error" } }, "Gmail says: “Internal error”"],
  ])("%s", async (_, reply, why) => {
    const chat = await gmailChat();
    appAnswers(reply);
    const { outcome, reason, answeredError, heard } = await approved(chat);
    expect({ outcome, reason, answeredError }).toEqual({ outcome: "unknown", reason: why, answeredError: true });
    expect(heard).toContain("The app answered with an error.");
    expect(heard).toContain("nothing shows whether the approved action ran.");
    expect(heard).not.toMatch(/did not run|nothing was (changed|sent)/i);
    expect(heard).toContain('"safe":false');
    // All of these are answers, so none of them shows the app as out of reach.
    expect(await answeredErrors(chat)).toEqual([true]);
    expect(await endings(chat)).toEqual([undefined]);

    // Asking again warns that it may run twice.
    let told = "";
    chat.model = (asked) => {
      told = asked.told;
      return alwaysSends(WARM)(asked);
    };
    await chat.say("Send it again.");
    expect(record(told)[0]!.status).toContain("the app answered with an error, so whether any of it was done is unknown");
    expect((await chat.openCards()).map(({ repeat }) => repeat)).toEqual([true]);
  });
});

describe("the app gave no answer to go by", () => {
  const cutOff = { ok: false, kind: "closed", outcome: "unknown" };
  test.each<[string, Reply | "dropped"]>([
    ["HTTP 502", { status: 502, body: "" }],
    ["HTTP 503 with an answer in it", { status: 503, body: { error: { message: "Try later." } } }],
    ["a redirect", { status: 307, body: "" }],
    ["a dropped connection", "dropped"],
    ["a call it cut off, as a JSON-RPC error", { error: { code: -32001, message: "Cut off.", data: cutOff } }],
    ["a call it cut off, with a code for a request it can't use", { error: { code: -32602, message: "Cut off.", data: cutOff } }],
    ["a call it cut off, as an MCP error", says(JSON.stringify(cutOff), true)],
    ["a call it cut off, as structured content", { result: { isError: true, content: [], structuredContent: cutOff } }],
  ])("%s", async (_, reply) => {
    const chat = await gmailChat();
    if (reply === "dropped") {
      const app = globalThis.fetch;
      vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
        if (String(init?.body ?? "").includes('"tools/call"')) throw new TypeError("fetch failed");
        return await app(input, init);
      });
    } else appAnswers(reply);
    const { outcome, answeredError, heard } = await approved(chat);
    expect({ outcome, answeredError }).toEqual({ outcome: "unknown", answeredError: undefined });
    // The step in the chat says the same as the card.
    expect(await answeredErrors(chat)).toEqual([false]);
    expect(await endings(chat)).toEqual(["unconfirmed"]);
    expect(heard).not.toMatch(/did not run|The app answered with an error/);
  });
});

test.each<[string, Reply, string]>([
  ["couldn't use the request", { error: { code: -32602, message: "There is no such site." } }, "failed"],
  ["sent Composio's kind of refusal", composioRefusal(403, "Not for you"), "unknown"],
  ["reported an error", says("Disk full", true), "unknown"],
  ["did it", says("Sent."), "executed"],
])("a server someone added themselves that %s", async (_, reply, expected) => {
  const chat = await gmailChat();
  await asOwnServer(chat);
  appAnswers(reply);
  expect((await approved(chat)).outcome).toBe(expected);
});

test("a search that ran but couldn't give its result back isn't shown as one that didn't run", async () => {
  const chat = await gmailChat();
  appAnswers(composio({ successful: false, data: { completed: true }, error: "The search finished, but its result couldn't be read." }));
  const { outcome, heard } = await approved(chat, { tool: "GMAIL_FETCH_EMAILS", args: "{}" });
  expect(outcome).toBe("unknown");
  expect(heard).not.toContain("did not run");
});

/** Whether each app call shows as a success in the chat, apart from its card. */
const steps = async (chat: Chat) =>
  (await chat.messages()).flatMap(({ phases }) => (phases ?? []).flatMap((step) => (step.kind === "mcp" ? [step.ok] : [])));

/** Whether each app call's step says the app answered with an error. */
const answeredErrors = async (chat: Chat) =>
  (await chat.messages()).flatMap(({ phases }) =>
    (phases ?? []).flatMap((step) => (step.kind === "mcp" ? [step.answeredError === true] : [])),
  );

/** What each app call's step says instead, when neither is right. */
const endings = async (chat: Chat) =>
  (await chat.messages()).flatMap(({ phases }) => (phases ?? []).flatMap((step) => (step.kind === "mcp" ? [step.ended] : [])));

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
    expect(result.answeredError).toBe(reason ? true : undefined);
    // The model still gets each action's own answer.
    expect(result.heard).toContain('"results"');
    // The step in the chat is a success only when something worked.
    expect(await steps(chat)).toEqual([worked.some(Boolean)]);
    expect(await answeredErrors(chat)).toEqual([!worked.some(Boolean)]);
    expect(await endings(chat)).toEqual([undefined]);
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
  expect(await answeredErrors(chat)).toEqual([false]);
  expect(await endings(chat)).toEqual([undefined]);
  expect(heard).toContain("The approved action did not run.");
});
