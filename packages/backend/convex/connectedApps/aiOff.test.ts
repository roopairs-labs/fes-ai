import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { alwaysSends, type Chat, email, gmailChat } from "../agentKit/approvalChat.fixtures";
import { aiOffSentence, appsWithAiOff } from "./aiOff";

/* An app whose admins turned AI off in it. The whole reply runs: the model, the
   gateway, the approval and what is saved. Gmail plays the app. */

vi.setConfig({ testTimeout: 30_000 });

const APP_URL = "https://backend.composio.dev/tool_router/trs_1/mcp";
const OFF = "AI_DISABLED";
const SAYS = aiOffSentence("Gmail");
const WARM = email("Walk-in at 50F");
const COLD = email("Walk-in at 20F");

const configure = (...apps: object[]) => vi.stubEnv("FES_CONNECTED_APPS", JSON.stringify(apps));

beforeEach(() => {
  configure({ mcpUrl: APP_URL, aiOff: { codes: [OFF, "-32050"] } });
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

type Refusal = { status: number; body: object } | { error: object } | { result: object };

/** From now on the app gives this answer to these requests. */
function appRefuses(refusal: Refusal, methods = ["initialize", "tools/list", "tools/call"]) {
  const before = globalThis.fetch;
  const requests: string[] = [];
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input) !== APP_URL) return await before(input, init);
    const { method, id } = JSON.parse(String(init?.body ?? "{}"));
    requests.push(method);
    if (!methods.includes(method)) return await before(input, init);
    return "status" in refusal
      ? Response.json(refusal.body, { status: refusal.status })
      : Response.json({ jsonrpc: "2.0", id, ...refusal });
  });
  return { requests, turnBackOn: () => vi.stubGlobal("fetch", before) };
}

const HTTP_REFUSAL: Refusal = { status: 403, body: { error: { code: OFF, message: "AI access is off." } } };
const inText = (value: object) => ({ content: [{ type: "text", text: JSON.stringify(value) }] });

const REFUSALS: [string, Refusal][] = [
  ["an HTTP 403", HTTP_REFUSAL],
  ["an HTTP 401, which usually means a new sign-in", { status: 401, body: { error: OFF } }],
  ["an HTTP 503, which usually means try again later", { status: 503, body: { code: OFF } }],
  ["a JSON-RPC error with the code in its data", { error: { code: -32000, message: "Off", data: { code: OFF } } }],
  ["a JSON-RPC error with a code of its own", { error: { code: -32050, message: "Off" } }],
];
const TOOL_REFUSALS: [string, Refusal][] = [
  ...REFUSALS,
  ["a tool error in text", { result: { isError: true, ...inText({ error: { code: OFF } }) } }],
  ["a tool error in structured content", { result: { isError: true, content: [], structuredContent: { code: OFF } } }],
];

const row = (chat: Chat) => chat.t.run((ctx) => ctx.db.get(chat.serverId));
const lastSteps = async (chat: Chat) => (await chat.messages()).at(-1)?.phases;

/** Asks the question and keeps all the model was told until the end. */
async function ask(chat: Chat, question: string, ...calls: string[]) {
  const heard: string[] = [];
  const answer = alwaysSends(...calls);
  chat.model = (asked) => {
    heard.push([asked.told, ...asked.results].join("\n"));
    return answer(asked);
  };
  await chat.say(question);
  return { heard: () => heard.join("\n") };
}

describe("the app refuses everything", () => {
  test.each(REFUSALS)("with %s: the reply says so, and the connection stays as it was", async (_, refusal) => {
    const chat = await gmailChat();
    appRefuses(refusal);
    const { heard } = await ask(chat, "Tell ops the walk-in is warm.", WARM);
    expect(appsWithAiOff(await lastSteps(chat))).toEqual(["Gmail"]);
    expect(heard()).toContain("Don't suggest trying again, reconnecting or signing in.");
    expect(heard()).not.toMatch(/Couldn't reach|Retry once/);
    expect(await chat.cards()).toEqual([]);
    const { lastError, authExpiredAt } = (await row(chat))!;
    expect({ lastError, authExpiredAt }).toEqual({});
  });

  test("it is asked once in a reply, however often the model tries", async () => {
    const chat = await gmailChat();
    const { requests } = appRefuses(HTTP_REFUSAL);
    let turns = 0;
    chat.model = () => (turns++ < 3 ? [WARM] : "I couldn't use Gmail.");
    await chat.say("Tell ops the walk-in is warm.");
    expect(turns).toBe(4);
    expect(requests).toEqual(["initialize"]);
  });

  test("the next message works as soon as it is on again", async () => {
    const chat = await gmailChat();
    const { turnBackOn } = appRefuses(HTTP_REFUSAL);
    await ask(chat, "Tell ops the walk-in is warm.", WARM);
    turnBackOn();
    const { heard } = await ask(chat, "It's on now.", WARM);
    expect(heard()).toContain("AI was turned off in Gmail when the reply above was written");
    expect(heard()).not.toContain("Do not repeat the same action");
    await chat.approve((await chat.openCards())[0]!);
    expect(chat.sent).toEqual([WARM]);
  });

  test("turned off between the card and Approve: the card says why nothing was sent", async () => {
    const chat = await gmailChat();
    await ask(chat, "Tell ops the walk-in is warm.", WARM);
    appRefuses(HTTP_REFUSAL);
    await chat.approve((await chat.openCards())[0]!);
    expect((await chat.cards())[0]).toMatchObject({ outcome: "cancelled", reason: SAYS });
    expect(chat.sent).toEqual([]);
  });

  test("turned off after the approval was used, before the call left", async () => {
    const chat = await gmailChat();
    await ask(chat, "Tell ops the walk-in is warm.", WARM);
    const real = globalThis.fetch;
    // The first one is to read the tools, before the approval is used.
    let handshakes = 0;
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(init?.body ?? "").includes('"initialize"') && ++handshakes === 2) {
        return Response.json({ error: { code: OFF } }, { status: 403 });
      }
      return await real(input, init);
    });
    await chat.approve((await chat.openCards())[0]!);
    expect((await chat.cards())[0]).toMatchObject({ outcome: "failed", reason: SAYS });
    expect(chat.sent).toEqual([]);
  });
});

describe("the app lists its tools and refuses the call", () => {
  test.each(TOOL_REFUSALS)("with %s: the card says it didn't run, and why", async (_, refusal) => {
    const chat = await gmailChat();
    appRefuses(refusal, ["tools/call"]);
    const { heard } = await ask(chat, "Tell ops the walk-in is warm.", WARM);
    await chat.approve((await chat.openCards())[0]!);
    expect((await chat.cards())[0]).toMatchObject({ decision: "approved", outcome: "failed", reason: SAYS });
    expect(heard()).toContain("so don't call it again");
    expect(appsWithAiOff(await lastSteps(chat))).toEqual(["Gmail"]);
    expect((await row(chat))?.authExpiredAt).toBeUndefined();
  });

  test("an app that keeps the code in a field of its own", async () => {
    configure({ mcpUrl: APP_URL, aiOff: { codes: [OFF], field: "kind" } });
    const chat = await gmailChat();
    appRefuses({ result: { isError: true, ...inText({ ok: false, kind: OFF, message: "Off" }) } }, ["tools/call"]);
    await ask(chat, "Tell ops the walk-in is warm.", WARM);
    await chat.approve((await chat.openCards())[0]!);
    expect((await chat.cards())[0]).toMatchObject({ outcome: "failed", reason: SAYS });
  });

  test("after that, the same reply puts up no card for it", async () => {
    const chat = await gmailChat();
    await ask(chat, "Tell ops the walk-in is warm.", WARM);
    const { requests } = appRefuses(HTTP_REFUSAL, ["tools/call"]);
    chat.model = ({ results }) => (results.length > 0 ? "Done." : [COLD]);
    await chat.approve((await chat.openCards())[0]!);
    expect(requests.filter((method) => method === "tools/call")).toHaveLength(1);
    expect(await chat.openCards()).toEqual([]);
  });
});

describe("what doesn't count", () => {
  const NOT_THIS: [string, Refusal][] = [
    ["the code in an answer that worked", { result: inText({ code: OFF }) }],
    ["the code of one item in a list", { result: { isError: true, ...inText({ items: [{ code: OFF }] }) } }],
    ["the code inside a sentence", { result: { isError: true, ...inText({ error: `Got ${OFF} from billing` }) } }],
    ["another code", { result: { isError: true, ...inText({ code: "NOT_FOUND" }) } }],
  ];
  test.each(NOT_THIS)("%s", async (_, answer) => {
    const chat = await gmailChat();
    appRefuses(answer, ["tools/call"]);
    await ask(chat, "Tell ops the walk-in is warm.", WARM);
    await chat.approve((await chat.openCards())[0]!);
    expect(appsWithAiOff(await lastSteps(chat))).toEqual([]);
  });

  test.each([
    ["no config", undefined],
    ["an entry for another address", [{ mcpUrl: "https://mcp.acme-jobs.example/mcp", aiOff: { codes: [OFF] } }]],
    ["an entry that doesn't say which answer means it", [{ mcpUrl: APP_URL }]],
  ])("the same refusal with %s is still an ordinary failure", async (_, apps) => {
    vi.stubEnv("FES_CONNECTED_APPS", apps && JSON.stringify(apps));
    const chat = await gmailChat();
    appRefuses(HTTP_REFUSAL, ["tools/call"]);
    await ask(chat, "Tell ops the walk-in is warm.", WARM);
    await chat.approve((await chat.openCards())[0]!);
    expect((await chat.cards())[0]?.reason).toBe("Gmail says: “AI access is off.”");
    expect(appsWithAiOff(await lastSteps(chat))).toEqual([]);
  });
});
