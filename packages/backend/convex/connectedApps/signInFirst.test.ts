import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { api } from "../_generated/api";
import { alwaysSends, type Chat, email, gmailChat, LIST } from "../agentKit/approvalChat.fixtures";
import { encryptSecret } from "../inference/crypto";
import { aiOffSentence, appsWithAiOff } from "./aiOff";
import { readHeldReply } from "./heldReply";
import { SIGN_IN_CHECK_MS } from "./signInCheck";

/* An app that ends every saved sign-in for good when its admins turn access off
   and on again. The whole reply runs. Gmail plays the app, at
   an address and with a sign-in of its own. */

vi.setConfig({ testTimeout: 30_000 });

const ACME = "https://mcp.acme-jobs.example/mcp";
const TOKENS = "https://acme-jobs.example/token";
const GMAIL = "https://backend.composio.dev/tool_router/trs_1/mcp";
const OFF = "AI_DISABLED";
const QUESTION = "Which jobs are open today?";
const READ = { tool: LIST, args: "{}" };

const configure = (entry: object = { checkSignIn: true }) =>
  vi.stubEnv("FES_CONNECTED_APPS", JSON.stringify([{ mcpUrl: ACME, aiOff: { codes: [OFF] }, ...entry }]));

beforeEach(() => {
  configure();
  vi.stubEnv("MCP_ENCRYPTION_KEY", btoa("m".repeat(32)));
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

type Answer = "works" | "ended" | "never" | { status: number; body?: object };

/** A chat with the app connected. `app.answer` is what it says to a request. */
async function acmeChat() {
  const chat = await gmailChat();
  const token = async (value: string) => ({
    authMode: "oauth" as const,
    oauth: { clientId: "fes-ai", authorizationEndpoint: "https://acme-jobs.example/authorize", tokenEndpoint: TOKENS, accessTokenCipher: await encryptSecret(value), connected: true },
  });
  const signedIn = await token("first");
  await chat.t.run((ctx) =>
    ctx.db.patch(chat.serverId, { url: ACME, composio: undefined, ...signedIn }),
  );
  const app = { answer: "works" as Answer, renewal: { status: 200, body: {} as object }, requests: [] as string[], asked: 0, renewed: 0 };
  const rest = globalThis.fetch;
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input) === TOKENS) {
      app.renewed += 1;
      return Response.json(app.renewal.body, { status: app.renewal.status });
    }
    if (String(input) !== ACME) return await rest(input, init);
    app.requests.push(JSON.parse(String(init?.body)).method);
    const { answer } = app;
    if (answer === "works") return await rest(GMAIL, init);
    if (answer === "ended") {
      return Response.json({ error: "invalid_token", error_description: "Sign in again." }, { status: 401 });
    }
    if (answer !== "never") return Response.json(answer.body ?? {}, { status: answer.status });
    return await new Promise<Response>((_, reject) =>
      init?.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError"))),
    );
  });
  chat.model = () => {
    app.asked += 1;
    return "Three jobs are open.";
  };
  return {
    chat,
    app,
    row: () => chat.t.run((ctx) => ctx.db.get(chat.serverId)),
    reply: async () => (await chat.messages()).at(-1)!,
    /** Its sign-in has run out, and has to be renewed before it can be used. */
    runOut: async () => {
      const { oauth } = (await chat.t.run((ctx) => ctx.db.get(chat.serverId)))!;
      const refreshTokenCipher = await encryptSecret("renew");
      await chat.t.run((ctx) => ctx.db.patch(chat.serverId, { oauth: { ...oauth!, refreshTokenCipher, expiresAt: 1 } }));
    },
    signInAgain: async () => {
      const again = await token("second");
      await chat.t.run((ctx) => ctx.db.patch(chat.serverId, { ...again, authExpiredAt: undefined, authRevision: 1 }));
      app.answer = "works";
    },
    /** What the page does once they are back, and for "Answer without it". */
    answerNow: async () => {
      const messageId = (await chat.messages()).at(-1)!._id;
      await chat.as.mutation(api.messages.resetAssistantMessage, { threadId: chat.threadId, messageId });
      await chat.settled();
    },
  };
}

const waitsFor = (content: string) => readHeldReply(content)?.map(({ name }) => name);

describe("a sign-in that ended for good", () => {
  test("is found before the model is asked, also when nobody chatted while access was off", async () => {
    const { chat, app, reply, row } = await acmeChat();
    app.answer = "ended";
    await chat.say(QUESTION);
    expect(app.asked).toBe(0);
    expect(app.requests).toEqual(["initialize"]);
    expect(await reply()).toMatchObject({ role: "assistant", status: "error", phases: [], signInOffered: [chat.serverId] });
    expect(waitsFor((await reply()).content)).toEqual(["Gmail"]);
    expect((await row())?.authExpiredAt).toBeDefined();
  });

  test("is found on the next message after a reply that heard AI was off", async () => {
    const { chat, app, reply, row } = await acmeChat();
    app.answer = { status: 403, body: { error: { code: OFF } } };
    chat.model = alwaysSends(READ);
    await chat.say(QUESTION);
    expect((await reply()).status).toBe("complete");
    expect((await row())?.authExpiredAt).toBeUndefined();
    app.answer = "ended";
    await chat.say("And now?");
    expect(waitsFor((await reply()).content)).toEqual(["Gmail"]);
  });

  test("is found when the app won't renew it either", async () => {
    const { chat, app, reply, runOut } = await acmeChat();
    await runOut();
    app.renewal = { status: 400, body: { error: "invalid_grant" } };
    await chat.say(QUESTION);
    expect(waitsFor((await reply()).content)).toEqual(["Gmail"]);
    expect(app).toMatchObject({ asked: 0, requests: [] });
  });

  /* Turning access off and on again closes the connection FES AI has, and so
     can a second sign-in by the same person somewhere else. */
  describe.each([
    ["the app closed the connection and opened again", { status: 503, body: { error: { code: OFF } } }],
    ["the same person signed in a second time, which ended this one", "works"],
  ] as [string, Answer][])("after replies that could use the app, %s", (_, before) => {
    test.each([
      ["it answers 401 while the sign-in still looks good", false, 0],
      ["it answers the renewal with invalid_grant", true, 1],
    ])("and %s", async (_how, renews, renewals) => {
      const { chat, app, reply, row, runOut, signInAgain, answerNow } = await acmeChat();
      await runOut();
      app.renewal = { status: 200, body: { access_token: "renewed", refresh_token: "renew again", expires_in: 3600 } };
      await chat.say(QUESTION);
      expect(await reply()).toMatchObject({ status: "complete", content: "Three jobs are open." });
      app.answer = before;
      await chat.say("And tomorrow?");
      expect((await reply()).status).toBe("complete");
      expect((await row())?.authExpiredAt).toBeUndefined();

      app.answer = "ended";
      app.renewal = { status: 400, body: { error: "invalid_grant" } };
      if (renews) await runOut();
      const asked = app.asked;
      const renewed = app.renewed;
      await chat.say("And on Friday?");
      expect(waitsFor((await reply()).content)).toEqual(["Gmail"]);
      expect(app.asked).toBe(asked);
      expect(app.renewed - renewed).toBe(renewals);

      await signInAgain();
      await answerNow();
      expect(await reply()).toMatchObject({ status: "complete", content: "Three jobs are open." });
      expect((await chat.messages()).filter(({ content }) => content === "And on Friday?")).toHaveLength(1);
    });
  });

  test("their message is answered once they are back, without sending it again", async () => {
    const { chat, app, reply, signInAgain, answerNow } = await acmeChat();
    app.answer = "ended";
    await chat.say(QUESTION);
    await signInAgain();
    await answerNow();
    expect(app.asked).toBe(1);
    expect(await reply()).toMatchObject({ status: "complete", content: "Three jobs are open." });
    expect((await chat.messages()).map(({ role, content }) => [role, content])).toEqual([
      ["user", QUESTION],
      ["assistant", "Three jobs are open."],
    ]);
  });

  test("waiting for them doesn't use up one of the day's free messages", async () => {
    vi.stubEnv("FES_FREE_DAILY_LIMIT", "1");
    const { chat, app, reply, signInAgain, answerNow } = await acmeChat();
    app.answer = "ended";
    await chat.say(QUESTION);
    await signInAgain();
    await answerNow();
    expect((await reply()).content).toBe("Three jobs are open.");
    await chat.say("And tomorrow?");
    expect((await reply()).content).toBe("__FREE_CAP__:user");
  });

  test("they can have the answer without the app, and aren't stopped again for it", async () => {
    const { chat, app, reply, answerNow } = await acmeChat();
    app.answer = "ended";
    await chat.say("What does Gmail say about today?");
    await answerNow();
    expect(app.asked).toBe(1);
    expect((await reply()).status).toBe("complete");

    await chat.say("What's the boiling point of R-410A?");
    expect((await reply()).content).toBe("Three jobs are open.");
    expect(app.asked).toBe(2);

    await chat.say("Look in Gmail again.");
    expect(waitsFor((await reply()).content)).toEqual(["Gmail"]);
    expect(app.asked).toBe(2);
  });

  test("a message that was waiting its turn goes out after the held one", async () => {
    const { chat, app, reply } = await acmeChat();
    app.answer = "ended";
    await chat.as.mutation(api.messages.sendUserMessage, { threadId: chat.threadId, content: QUESTION });
    await chat.as.mutation(api.messageQueue.enqueue, { threadId: chat.threadId, content: "And tomorrow?" });
    await chat.settled();
    expect((await chat.messages()).map(({ status }) => status)).toEqual([undefined, "error", undefined, "complete"]);
    expect((await reply()).content).toBe("Three jobs are open.");
  });
});

describe("anything short of a refused sign-in", () => {
  test("a sign-in that works: the model is asked, and uses the list that was read", async () => {
    const { chat, app, reply, row } = await acmeChat();
    chat.model = alwaysSends(READ);
    await chat.say(QUESTION);
    expect((await reply()).status).toBe("complete");
    expect(app.requests.filter((method) => method === "tools/list")).toHaveLength(1);
    expect((await row())?.authExpiredAt).toBeUndefined();
  });

  test.each([
    ["is down", { status: 503 }],
    ["has a firewall in front of it", { status: 403 }],
    ["is too busy", { status: 429 }],
    ["has AI turned off", { status: 401, body: { error: OFF } }],
  ] as [string, Answer][])("an app that %s doesn't stop the reply, and stays signed in", async (_, answer) => {
    const { chat, app, reply, row } = await acmeChat();
    app.answer = answer;
    await chat.say(QUESTION);
    expect(await reply()).toMatchObject({ status: "complete", content: "Three jobs are open." });
    expect((await row())?.authExpiredAt).toBeUndefined();
  });

  test.each([
    ["with no reason", {}],
    ["with an OAuth error, as an app with AI turned off can", { error: "access_denied" }],
  ])("a renewal that gets a 503 %s doesn't stop the reply, and stays signed in", async (_, body) => {
    const { chat, app, reply, row, runOut } = await acmeChat();
    await runOut();
    app.renewal = { status: 503, body };
    await chat.say(QUESTION);
    expect((await reply()).status).toBe("complete");
    expect(app.renewed).toBe(1);
    expect((await row())?.authExpiredAt).toBeUndefined();
  });

  test("an app that never answers holds the reply up for a moment at most, and stays signed in", async () => {
    const { chat, app, reply, row } = await acmeChat();
    app.answer = "never";
    let askedAfter = Infinity;
    const start = Date.now();
    chat.model = () => {
      askedAfter = Date.now() - start;
      return "Three jobs are open.";
    };
    await chat.say(QUESTION);
    expect((await reply()).status).toBe("complete");
    expect(askedAfter).toBeGreaterThanOrEqual(SIGN_IN_CHECK_MS);
    expect(askedAfter).toBeLessThan(SIGN_IN_CHECK_MS + 1_500);
    expect((await row())?.authExpiredAt).toBeUndefined();
  });
});

test.each([[{}], [{ checkSignIn: false }], [{ checkSignIn: "yes" }]])(
  "an app whose entry doesn't ask for it (%j) hears nothing until the model calls it",
  async (entry) => {
    configure(entry);
    const { chat, app, reply } = await acmeChat();
    app.answer = "ended";
    await chat.say(QUESTION);
    expect(app.requests).toEqual([]);
    expect((await reply()).content).toBe("Three jobs are open.");
  },
);

describe("a sign-in that has run out while AI is turned off in the app", () => {
  const OFF_REPLY = { status: 503, body: { error: "access_denied", kind: OFF } };
  const inKind = { aiOff: { codes: [OFF], field: "kind" } };

  /** Asks a question the model needs the app for. The renewal gets this answer. */
  async function askWithRenewal(renewal: { status: number; body: object }) {
    const acme = await acmeChat();
    await acme.runOut();
    acme.app.renewal = renewal;
    const heard: string[] = [];
    acme.chat.model = ({ results }) => {
      heard.push(...results);
      return results.length < 2 ? [READ] : "Done.";
    };
    await acme.chat.say(QUESTION);
    return { ...acme, heard: () => heard.join("\n") };
  }

  describe.each([true, false])("with checkSignIn: %s", (checkSignIn) => {
    beforeEach(() => configure({ ...inKind, checkSignIn }));

    test.each([503, 403, 400])("a renewal refused with HTTP %i and its code: the reply says so, and asks once", async (status) => {
      const { app, reply, row, heard } = await askWithRenewal({ ...OFF_REPLY, status });
      const { phases, ...message } = await reply();
      expect(message).toMatchObject({ status: "complete", content: "Done." });
      expect(appsWithAiOff(phases)).toEqual(["Gmail"]);
      expect(JSON.stringify(phases)).not.toContain("reconnectServerId");
      expect(heard()).toContain("Don't suggest trying again, reconnecting or signing in.");
      expect(heard()).not.toMatch(/couldn't be renewed|asking again/);
      expect(app).toMatchObject({ renewed: 1, requests: [] });
      const { authExpiredAt, lastError, oauth } = (await row())!;
      expect({ authExpiredAt, lastError }).toEqual({});
      expect(oauth?.refreshTokenCipher).toBeDefined();
    });

    test("the next message works once it is on again", async () => {
      const { chat, app, reply } = await askWithRenewal(OFF_REPLY);
      app.renewal = { status: 200, body: { access_token: "renewed", expires_in: 3600 } };
      chat.model = alwaysSends(READ);
      await chat.say("It's on now.");
      expect(appsWithAiOff((await reply()).phases)).toEqual([]);
      expect(app.renewed).toBe(2);
      expect(app.requests).toContain("tools/list");
    });

    test.each([
      ["a 503 with the code in another field", { status: 503, body: { error: OFF } }],
      ["a 503 with another code", { status: 503, body: { error: "access_denied", kind: "BUSY" } }],
      ["a 503 with temporarily_unavailable", { status: 503, body: { error: "temporarily_unavailable" } }],
      ["a 503 with no reason", { status: 503, body: {} }],
      ["a 503 with the code and invalid_grant", { status: 503, body: { error: "invalid_grant", kind: OFF } }],
      ["a 408 with the code and invalid_grant", { status: 408, body: { error: "invalid_grant", kind: OFF } }],
      ["a 429 with the code and invalid_grant", { status: 429, body: { error: "invalid_grant", kind: OFF } }],
    ])("%s still says that the sign-in couldn't be renewed", async (_, renewal) => {
      const { reply, row, heard } = await askWithRenewal(renewal);
      expect(appsWithAiOff((await reply()).phases)).toEqual([]);
      expect(heard()).toContain("its sign-in couldn't be renewed just now");
      expect((await row())?.authExpiredAt).toBeUndefined();
    });

    test("a 400 with invalid_grant still ends the sign-in, whatever else the answer says", async () => {
      const { reply, row } = await askWithRenewal({ status: 400, body: { error: "invalid_grant", kind: OFF } });
      expect((await row())?.authExpiredAt).toBeDefined();
      const { content, phases } = await reply();
      expect(appsWithAiOff(phases)).toEqual([]);
      if (checkSignIn) expect(waitsFor(content)).toEqual(["Gmail"]);
      else expect(JSON.stringify(phases)).toContain("reconnectServerId");
    });
  });

  test.each([
    ["no entry", undefined],
    ["an entry for another address", [{ mcpUrl: "https://mcp.other.example/mcp", ...inKind }]],
    ["an entry that doesn't say which answer means it", [{ mcpUrl: ACME }]],
  ])("the same answer with %s says that the sign-in couldn't be renewed", async (_, apps) => {
    vi.stubEnv("FES_CONNECTED_APPS", apps && JSON.stringify(apps));
    const { reply, heard } = await askWithRenewal(OFF_REPLY);
    expect(appsWithAiOff((await reply()).phases)).toEqual([]);
    expect(heard()).toContain("its sign-in couldn't be renewed just now");
  });

  test("an approved call isn't sent, and its card says why", async () => {
    configure(inKind);
    const { chat, app, row, runOut } = await acmeChat();
    chat.model = alwaysSends(email("Walk-in at 50F"));
    await chat.say("Tell ops the walk-in is warm.");
    await runOut();
    app.renewal = OFF_REPLY;
    await chat.approve((await chat.openCards())[0]!);
    expect((await chat.cards())[0]).toMatchObject({ outcome: "cancelled", reason: aiOffSentence("Gmail") });
    expect(chat.sent).toEqual([]);
    expect((await row())?.authExpiredAt).toBeUndefined();
  });
});

test("an approval that is already given still ends on its own card", async () => {
  const { chat, app } = await acmeChat();
  chat.model = alwaysSends(email("Walk-in at 50F"));
  await chat.say("Tell ops the walk-in is warm.");
  app.answer = "ended";
  await chat.approve((await chat.openCards())[0]!);
  expect((await chat.cards())[0]).toMatchObject({
    outcome: "cancelled",
    reason: expect.stringContaining("Gmail needs you to sign in again."),
  });
  expect((await chat.messages()).filter(({ content }) => readHeldReply(content))).toEqual([]);
  expect(chat.sent).toEqual([]);
});
