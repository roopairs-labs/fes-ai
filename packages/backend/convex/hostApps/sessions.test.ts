import { beforeAll, beforeEach, afterEach, describe, expect, test, vi } from "vitest";

import { alwaysSends, type Card, type Chat, DRAFT, email, gmailChat, onTheWay } from "../agentKit/approvalChat.fixtures";
import { api, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { acmeJobs, COMPANY, goodClaims, ISSUER, makeKeys, noticeClaims, signPass } from "./hostApp.fixtures";
import { NOTICE_TYPE } from "./notice";
import { SESSION_MS } from "./sessionState";

/* What happens to a session a host app opened once AI is turned off there. The
   backend, the reply, the gateway and the approvals are the real ones. */

vi.setConfig({ testTimeout: 30_000 });

const HERE = "https://fes.test";
const THERE = "https://app.acme-jobs.example";
const GMAIL = "https://backend.composio.dev/tool_router/trs_1/mcp";
const WARM = email("Walk-in at 50F");
const SECOND = 1000;
const STOPPED = "Your session from Acme Jobs has ended, so I stopped here.";

let keys: Awaited<ReturnType<typeof makeKeys>>;
let stranger: typeof keys;
beforeAll(async () => {
  [keys, stranger] = await Promise.all([makeKeys(), makeKeys()]);
});
beforeEach(() => {
  vi.stubEnv("SITE_URL", HERE);
  register();
  for (const how of ["log", "warn", "error"] as const) vi.spyOn(console, how).mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const register = (more: object = {}) =>
  vi.stubEnv("FES_HOST_APPS", JSON.stringify([{ ...acmeJobs(THERE, keys.publicKey), ...more }]));

const as = (chat: Chat, sid?: string) =>
  chat.t.withIdentity({ subject: "alice", issuer: "https://test.fes.ai", tokenIdentifier: "https://test.fes.ai|alice", sid });

const passAt = (at: number, company = COMPANY) =>
  signPass(keys.privateKey, { ...goodClaims(HERE, "acme-7", at), company, exp: Math.floor(at / SECOND) + 30 });
const redeem = async (chat: Chat, pass: string) =>
  await chat.t.mutation(api.hostApps.signIn.redeem, { pass, origin: THERE });

const expectTicket = (chat: Chat, arrival: Id<"hostSessions">, sessionIds: string[]) =>
  chat.t.mutation(api.hostApps.sessions.expectTicket, { arrival, sessionIds });

/** Trades a pass for a ticket, as our web app does. Clerk says that Alice is
 *  also signed in by herself. */
async function getTicket(chat: Chat, { at = Date.now(), company = COMPANY } = {}) {
  const answer = await redeem(chat, await passAt(at, company));
  if (answer.status !== "accepted") throw new Error(`The pass was ${answer.status}.`);
  expect(await expectTicket(chat, answer.arrival, ["sess_own"])).toBe(true);
  return answer.arrival;
}

/** Opens FES AI from Acme Jobs, in a new session. */
async function open(chat: Chat, sid: string, options?: { at?: number; company?: string }) {
  const arrival = await getTicket(chat, options);
  expect(await as(chat, sid).mutation(api.hostApps.sessions.begin, { arrival, fresh: true })).toBe("ready");
  return arrival;
}

/** A chat in a session from Acme Jobs. Its pass was made five seconds ago, so
 *  there is time for a switch since. */
async function hostChat() {
  const chat = await gmailChat({ sid: "sess_acme" });
  await chat.t.run(async (ctx) => {
    const now = Date.now();
    const workspaceId = await ctx.db.insert("workspaces", { name: "Rivera", ownerUserId: "bea", createdAt: now, kind: "company" });
    await ctx.db.insert("memberships", {
      workspaceId, userId: "alice", email: "alice@fes.test", role: "member", status: "active", createdAt: now, updatedAt: now,
    });
  });
  await chat.t.mutation(internal.hostApps.links.link, { issuer: ISSUER, hostUserId: "acme-7", userId: "alice" });
  const arrival = await open(chat, "sess_acme", { at: Date.now() - 5 * SECOND });
  return { ...chat, chat, arrival };
}

const signNotice = (ai: "on" | "off", options: { at?: number; company?: string } = {}) =>
  signPass(keys.privateKey, noticeClaims(HERE, ai, options), { alg: "ES256", typ: NOTICE_TYPE });
const post = async (chat: Chat, body: string) =>
  (await chat.t.fetch("/host-apps/notice", { method: "POST", body })).status;
async function tell(chat: Chat, ai: "on" | "off", options?: { at?: number; company?: string }) {
  expect(await post(chat, await signNotice(ai, options))).toBe(200);
  await chat.settled();
}

const approve = (chat: Chat, sid: string, card: Card) =>
  as(chat, sid).mutation(api.agentApprovals.decideApproval, {
    approvalId: card.approvalId as Id<"agentApprovals">,
    decision: "approved",
  });
const pickSubject = (chat: Chat, sid: string, card: Card) =>
  as(chat, sid).mutation(api.agentFieldApprovals.approveFields, {
    approvalId: card.approvalId as Id<"agentApprovals">,
    decision: "approved",
    approvedFields: ["subject"],
  });

/** A card for a draft whose changes can be approved one by one. */
async function askForADraft(chat: Chat) {
  const partialApprovals = { [DRAFT]: { changes: "changes", metaKey: "example.com/approved-fields" } };
  vi.stubEnv("FES_CONNECTED_APPS", JSON.stringify([
    { mcpUrl: "https://backend.composio.dev/tool_router/trs_1/mcp", partialApprovals },
  ]));
  const changes = {
    type: "object",
    minProperties: 1,
    additionalProperties: false,
    properties: { subject: { type: "string" }, body: { type: "string" } },
  };
  const inputSchema = { type: "object", required: ["changes"], additionalProperties: false, properties: { changes } };
  const gmail = globalThis.fetch;
  const drafts: unknown[] = [];
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const { method, id, params } = JSON.parse(String(init?.body ?? "{}"));
    const reply = (result: object) => Response.json({ jsonrpc: "2.0", id, result });
    if (method === "initialize") return reply({ protocolVersion: "2025-06-18" });
    if (method === "tools/list") return reply({ tools: [{ name: DRAFT, inputSchema }] });
    if (method === "tools/call") drafts.push(params);
    return await gmail(input, init);
  });
  const args = JSON.stringify({ changes: { subject: "Walk-in", body: "It is at 50F." } });
  chat.model = alwaysSends({ tool: DRAFT, args });
  await chat.say("Draft a note about the walk-in.");
  return { card: (await chat.openCards())[0]!, drafts };
}

const read = (chat: Chat, sid: string) => as(chat, sid).query(api.messages.listForThread, { threadId: chat.threadId });
const send = (chat: Chat, sid: string, thread: { threadId?: Id<"threads"> } = {}) =>
  as(chat, sid).mutation(api.messages.sendUserMessage, { ...thread, content: "Is the walk-in still warm?" });
const isIn = async (chat: Chat, sid: string) =>
  await read(chat, sid).then(
    () => true,
    () => false,
  );
const rowOf = (chat: Chat, id: Id<"hostSessions">) => chat.t.run((ctx) => ctx.db.get(id));
const SIGNED_OUT = "NOT_SIGNED_IN";

describe("after AI is turned off, the old session", () => {
  test("can't send, start a chat, read one or try a reply again, in any tab", async () => {
    const { chat } = await hostChat();
    await chat.say("Is the walk-in warm?");
    const reply = (await chat.messages()).at(-1)!;
    const before = await chat.messages();
    await tell(chat, "off");

    for (const tab of [chat.as, as(chat, "sess_acme")]) {
      const { threadId } = chat;
      await expect(tab.mutation(api.messages.sendUserMessage, { threadId, content: "Hi" })).rejects.toThrow(SIGNED_OUT);
      await expect(tab.mutation(api.messages.sendUserMessage, { content: "Hi" })).rejects.toThrow(SIGNED_OUT);
      await expect(tab.mutation(api.messageQueue.enqueue, { threadId, content: "Hi" })).rejects.toThrow(SIGNED_OUT);
      await expect(tab.query(api.messages.listForThread, { threadId })).rejects.toThrow(SIGNED_OUT);
      await expect(tab.mutation(api.messages.resetAssistantMessage, { threadId, messageId: reply._id })).rejects.toThrow(SIGNED_OUT);
    }
    expect(await chat.as.query(api.membership.access.me, {})).toMatchObject({ signedIn: false, endedHostApp: "Acme Jobs" });
    expect(await chat.messages()).toEqual(before);
  });

  test("is refused at once, before anything has been cleaned up", async () => {
    const { chat, arrival } = await hostChat();
    expect(await post(chat, await signNotice("off"))).toBe(200);
    expect((await rowOf(chat, arrival))!.endedAt).toBeUndefined();
    expect(await isIn(chat, "sess_acme")).toBe(false);
    /* What every action asks before it does anything. */
    expect(await as(chat, "sess_acme").query(internal.membership.guard.resolveForAction, {})).toBeNull();
    expect(await as(chat, "sess_own").query(internal.membership.guard.resolveForAction, {})).not.toBeNull();
    await chat.settled();
    expect((await rowOf(chat, arrival))!.endedWhy).toBe("AI turned off");
  });

  test("is the only one that ends", async () => {
    const { chat } = await hostChat();
    await open(chat, "sess_other_company", { company: "43" });
    await tell(chat, "off");
    expect(await isIn(chat, "sess_acme")).toBe(false);
    expect(await isIn(chat, "sess_other_company")).toBe(true);
    expect(await isIn(chat, "sess_own")).toBe(true);
    await send(chat, "sess_own", { threadId: chat.threadId });
    await chat.settled();
    expect((await chat.messages()).at(-1)).toMatchObject({ status: "complete", content: "Done." });
  });

  test("has its running reply stopped, also while an app is busy with a call", async () => {
    const { chat } = await hostChat();
    chat.model = alwaysSends(WARM);
    await chat.say("Tell ops the walk-in is warm.");
    let asked = 0;
    chat.model = () => {
      asked += 1;
      return "It never gets here.";
    };
    chat.meanwhile = async () => {
      expect(await post(chat, await signNotice("off"))).toBe(200);
      await vi.waitFor(async () => expect((await chat.messages()).at(-1)?.status).toBe("complete"));
    };
    await chat.approve((await chat.openCards())[0]!);
    expect(asked).toBe(0);
    expect((await chat.messages()).at(-1)).toMatchObject({ status: "complete", content: STOPPED });
  });

  test("gets no app called for a reply that was still thinking", async () => {
    const { chat } = await hostChat();
    chat.model = async () => {
      await post(chat, await signNotice("off"));
      return [WARM];
    };
    await chat.say("Tell ops the walk-in is warm.");
    expect((await chat.messages()).at(-1)?.phases).toEqual([]);
    expect(chat.calls).toEqual([]);
    expect((await chat.messages()).at(-1)).toMatchObject({ status: "complete", content: STOPPED });
  });

  test("leaves no approval that can still run, for anyone", async () => {
    const { chat } = await hostChat();
    chat.model = alwaysSends(WARM);
    await chat.say("Tell ops the walk-in is warm.");
    const [card] = await chat.openCards();
    await tell(chat, "off");
    const answer = (sid: string) =>
      as(chat, sid).mutation(api.agentApprovals.decideApproval, {
        approvalId: card!.approvalId as Id<"agentApprovals">,
        decision: "approved",
      });
    await expect(answer("sess_acme")).rejects.toThrow(SIGNED_OUT);
    await expect(answer("sess_own")).rejects.toThrow("This request was cancelled.");
    await chat.settled();
    expect(chat.sent).toEqual([]);
  });

  test("can't have an approval run that it had already given", async () => {
    const { chat } = await hostChat();
    chat.model = alwaysSends(WARM);
    await chat.say("Tell ops the walk-in is warm.");
    const [card] = await chat.openCards();
    await chat.pressApprove(card!);
    await post(chat, await signNotice("off"));
    await chat.settled();
    expect(chat.sent).toEqual([]);
  });

  test.each([
    ["on, the part of a request that was picked runs", "on", 1],
    ["off, that part can't run", "off", 0],
  ] as const)("with AI %s", async (_, ai, runs) => {
    const { chat } = await hostChat();
    const { card, drafts } = await askForADraft(chat);
    expect(await pickSubject(chat, "sess_acme", card)).toEqual({ status: "approved" });
    await post(chat, await signNotice(ai));
    await chat.settled();
    expect(drafts).toHaveLength(runs);
  });

  /* From here on nothing has been cleaned up yet when it is checked, and the
     person answers from a session of their own. */
  test("can't have its request approved from another session either, whole or in part", async () => {
    const { chat } = await hostChat();
    chat.model = alwaysSends(WARM);
    await chat.say("Tell ops the walk-in is warm.");
    const [whole] = await chat.openCards();
    expect(await post(chat, await signNotice("off"))).toBe(200);
    expect(await approve(chat, "sess_own", whole!)).toEqual({ status: "cancelled" });
    await chat.settled();
    expect(chat.sent).toEqual([]);

    const again = await hostChat();
    const { card, drafts } = await askForADraft(again.chat);
    expect(await post(again.chat, await signNotice("off"))).toBe(200);
    expect(await pickSubject(again.chat, "sess_own", card)).toEqual({ status: "cancelled" });
    await again.chat.settled();
    expect(drafts).toEqual([]);
  });

  test.each([
    ["another session had approved", "sess_acme", "sess_own"],
    ["was asked for in another session", "sess_own", "sess_acme"],
  ])("can't have a request run that %s, at any point before the call leaves", async (_, asks, answers) => {
    for (const when of [undefined, "before the approval is used", "before the call leaves"] as const) {
      const { chat } = await hostChat();
      chat.model = alwaysSends(WARM);
      await as(chat, asks).mutation(api.messages.sendUserMessage, { threadId: chat.threadId, content: "Tell ops." });
      await chat.settled();
      const [card] = await as(chat, "sess_own")
        .query(api.messages.listForThread, { threadId: chat.threadId })
        .then((messages) => (messages as { phases?: Card[] }[]).flatMap(({ phases }) => phases ?? []))
        .then((phases) => phases.filter(({ kind }) => kind === "approval"));
      /* Only says that AI is off. The cleanup it would start isn't. */
      const turnOff = () =>
        chat.t.run(async (ctx) => {
          const company = await ctx.db.query("hostCompanies").first();
          if (company) await ctx.db.patch(company._id, { offAt: Date.now() });
          else await ctx.db.insert("hostCompanies", { issuer: ISSUER, company: COMPANY, offAt: Date.now() });
        });
      if (when) onTheWay(when, turnOff);
      expect(await approve(chat, answers, card!)).toEqual({ status: "approved" });
      if (!when) await turnOff();
      await chat.settled();
      expect(chat.sent, when ?? "right after the answer").toEqual([]);
    }
  });

  test("doesn't get its queued message answered", async () => {
    const { chat } = await hostChat();
    let asked = 0;
    chat.model = async () => {
      asked += 1;
      if (asked > 1) return "It never gets here.";
      await chat.as.mutation(api.messageQueue.enqueue, { threadId: chat.threadId, content: "And the freezer?" });
      await post(chat, await signNotice("off"));
      return "Half an answer";
    };
    await chat.say("Is the walk-in warm?");
    expect(asked).toBe(1);
    const said = (await chat.messages()).map(({ content }) => content);
    expect(said).toContain("And the freezer?");
    expect(said.at(-1)).toBe(STOPPED);
  });
});

describe("notices", () => {
  test("one that never arrives: the session ends by itself", async () => {
    const { chat, arrival } = await hostChat();
    const { until, passMadeAt } = (await rowOf(chat, arrival))!;
    expect(until - passMadeAt).toBe(SESSION_MS);
    vi.useFakeTimers({ now: until - SECOND, toFake: ["Date"] });
    try {
      expect(await isIn(chat, "sess_acme")).toBe(true);
      vi.setSystemTime(until);
      /* By the clock alone, before anything has run. */
      expect(await isIn(chat, "sess_acme")).toBe(false);
      await expect(send(chat, "sess_acme")).rejects.toThrow(SIGNED_OUT);
      await chat.t.mutation(internal.hostApps.endings.endIfNotRenewed, { hostSessionId: arrival });
      expect((await rowOf(chat, arrival))!.endedWhy).toBe("not renewed");
    } finally {
      vi.useRealTimers();
    }
  });

  test('"on" gives an open session more time from when it was so, and the same one twice gives no more', async () => {
    const { chat, arrival } = await hostChat();
    const { until } = (await rowOf(chat, arrival))!;
    const at = Date.now();
    const notice = await signNotice("on", { at });
    for (let i = 0; i < 2; i += 1) expect(await post(chat, notice)).toBe(200);
    vi.useFakeTimers({ now: until + SECOND, toFake: ["Date"] });
    try {
      await chat.t.mutation(internal.hostApps.endings.endIfNotRenewed, { hostSessionId: arrival });
      expect(await isIn(chat, "sess_acme")).toBe(true);
      vi.setSystemTime(at + SESSION_MS);
      await chat.t.mutation(internal.hostApps.endings.endIfNotRenewed, { hostSessionId: arrival });
      expect(await isIn(chat, "sess_acme")).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  test("an off that arrives late, after AI is on again, ends the old session and not the new one", async () => {
    const { chat } = await hostChat();
    const off = await signNotice("off", { at: Date.now() - 3 * SECOND });
    await tell(chat, "on", { at: Date.now() - SECOND });
    await open(chat, "sess_new");
    for (let i = 0; i < 2; i += 1) {
      expect(await post(chat, off)).toBe(200);
      await chat.settled();
      expect(await isIn(chat, "sess_acme")).toBe(false);
      expect(await isIn(chat, "sess_new")).toBe(true);
    }
  });

  test("an old on that arrives after off opens nothing", async () => {
    const { chat } = await hostChat();
    const on = await signNotice("on", { at: Date.now() - 2 * SECOND });
    await tell(chat, "off");
    expect(await post(chat, on)).toBe(200);
    expect(await isIn(chat, "sess_acme")).toBe(false);
    await tell(chat, "on");
    expect(await isIn(chat, "sess_acme")).toBe(false);
  });

  test("only a pass made after the switch opens a session again, for the same person in the same browser too", async () => {
    const { chat } = await hostChat();
    const early = await passAt(Date.now() - 4 * SECOND);
    await tell(chat, "off", { at: Date.now() - 2 * SECOND });
    expect(await redeem(chat, early)).toEqual({ status: "refused" });
    const arrival = await getTicket(chat);
    expect(await chat.as.mutation(api.hostApps.sessions.begin, { arrival, fresh: false })).toBe("sign in again");
    expect(await as(chat, "sess_new").mutation(api.hostApps.sessions.begin, { arrival, fresh: true })).toBe("ready");
    expect(await isIn(chat, "sess_new")).toBe(true);
    expect(await isIn(chat, "sess_acme")).toBe(false);
  });

  test("are refused when they aren't good, and then change nothing", async () => {
    const { chat } = await hostChat();
    const claims = noticeClaims(HERE, "off");
    const header = { alg: "ES256", typ: NOTICE_TYPE };
    const now = Math.floor(Date.now() / SECOND);
    const bad = [
      "",
      "not a notice",
      await signPass(stranger.privateKey, claims, header),
      /* A sign-in pass, which has another type. */
      await signPass(keys.privateKey, claims),
      ...(await Promise.all(
        [
          { aud: "https://other.example" },
          { iss: "https://other.example" },
          { iat: now - 120, exp: now - 60 },
          { exp: now + 3600 },
          { at: Date.now() + 60 * SECOND },
          { at: undefined },
          { ai: "maybe" },
          { company: "" },
        ].map((change) => signPass(keys.privateKey, { ...claims, ...change }, header)),
      )),
    ];
    for (const notice of bad) expect(await post(chat, notice)).toBe(401);
    await chat.settled();
    expect(await isIn(chat, "sess_acme")).toBe(true);
    /* And a notice is no pass. */
    expect(await redeem(chat, await signNotice("on"))).toEqual({ status: "refused" });
  });

  test("get nothing while no app is registered, and its old sessions are over", async () => {
    const { chat } = await hostChat();
    vi.stubEnv("FES_HOST_APPS", "");
    expect(await post(chat, await signNotice("on"))).toBe(404);
    expect(await isIn(chat, "sess_acme")).toBe(false);
    expect(await isIn(chat, "sess_own")).toBe(true);
  });
});

test("the app's own answer that AI is off ends the session, and only when it is that app", async () => {
  vi.stubEnv("FES_CONNECTED_APPS", JSON.stringify([{ mcpUrl: GMAIL, aiOff: { codes: ["AI_DISABLED"] } }]));
  for (const mcpUrl of [undefined, GMAIL]) {
    register(mcpUrl ? { mcpUrl } : {});
    const { chat } = await hostChat();
    const { fetch } = globalThis;
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) =>
      String(input) === GMAIL ? Response.json({ code: "AI_DISABLED" }, { status: 403 }) : await fetch(input, init),
    );
    chat.model = alwaysSends(WARM);
    await chat.say("Tell ops the walk-in is warm.");
    expect(await isIn(chat, "sess_acme")).toBe(mcpUrl === undefined);
    expect(await isIn(chat, "sess_own")).toBe(true);
  }
});

describe("which session a pass opened", () => {
  const created = (chat: Chat, sessionId: string, eventAt = Date.now()) =>
    chat.t.mutation(internal.membership.clerkEvents.apply, {
      messageId: crypto.randomUUID(),
      event: { type: "session.created", subject: "alice", sessionId, eventAt },
    });

  test("a page that never says so gains nothing: Clerk tells us", async () => {
    const { chat } = await hostChat();
    for (const sid of ["sess_quiet", "sess_quieter"]) {
      expect(await isIn(chat, sid)).toBe(false);
      expect(await as(chat, sid).query(api.membership.access.me, {})).toMatchObject({ signedIn: false, checkingSession: true });
      await created(chat, sid);
      expect(await isIn(chat, sid)).toBe(true);
    }
    await tell(chat, "off");
    expect(await isIn(chat, "sess_quiet")).toBe(false);
    expect(await isIn(chat, "sess_quieter")).toBe(false);
  });

  test("with two tickets at a time, only the page can say which one it was", async () => {
    const { chat } = await hostChat();
    const other = await getTicket(chat, { company: "43" });
    await created(chat, "sess_new");
    expect(await isIn(chat, "sess_new")).toBe(false);
    expect(await as(chat, "sess_new").mutation(api.hostApps.sessions.begin, { arrival: other, fresh: true })).toBe("ready");
    await created(chat, "sess_new");
    await tell(chat, "off");
    expect(await isIn(chat, "sess_new")).toBe(true);
    await tell(chat, "off", { company: "43" });
    expect(await isIn(chat, "sess_new")).toBe(false);
  });

  test("a session that is known to be their own stays so, whatever comes in late", async () => {
    const { chat, arrival } = await hostChat();
    await created(chat, "sess_own");
    const another = await getTicket(chat);
    expect(await as(chat, "sess_own").mutation(api.hostApps.sessions.begin, { arrival: another, fresh: true })).toBe("ready");
    expect((await rowOf(chat, another))!.sessionId).toBeUndefined();
    expect((await rowOf(chat, arrival))!.sessionId).toBe("sess_acme");
    await tell(chat, "off");
    expect(await isIn(chat, "sess_own")).toBe(true);
  });

  test("their own sign-in at another time stays their own", async () => {
    const { chat } = await hostChat();
    expect(await isIn(chat, "sess_later")).toBe(false);
    await created(chat, "sess_yesterday", Date.now() - 24 * 60 * 60 * SECOND);
    await created(chat, "sess_later", Date.now() + 10 * 60 * SECOND);
    await tell(chat, "off");
    expect(await isIn(chat, "sess_yesterday")).toBe(true);
    expect(await isIn(chat, "sess_later")).toBe(true);
  });

  test("someone who had signed in by themselves keeps that session as it was", async () => {
    const { chat } = await hostChat();
    const arrival = await getTicket(chat, { at: Date.now() - 4 * SECOND });
    expect(await as(chat, "sess_own").mutation(api.hostApps.sessions.begin, { arrival, fresh: false })).toBe("ready");
    await tell(chat, "off");
    expect(await isIn(chat, "sess_own")).toBe(true);
  });

  test("nobody else can take it, and a token that doesn't name its session is refused", async () => {
    const { chat } = await hostChat();
    const arrival = await getTicket(chat);
    const bea = chat.t.withIdentity({ subject: "bea", sid: "sess_bea" });
    expect(await bea.mutation(api.hostApps.sessions.begin, { arrival, fresh: true })).toBe("refused");
    await expect(as(chat).query(api.messages.listForThread, { threadId: chat.threadId })).rejects.toThrow(SIGNED_OUT);
  });

  test("trading a pass without our web app gets nowhere", async () => {
    const { chat } = await hostChat();
    const { arrival } = (await redeem(chat, await passAt(Date.now()))) as { arrival: Id<"hostSessions"> };
    /* No ticket was made for it. */
    expect(await as(chat, "sess_new").mutation(api.hostApps.sessions.begin, { arrival, fresh: true })).toBe("refused");
    /* A session that wasn't known before still isn't. */
    expect(await expectTicket(chat, arrival, ["sess_own", "sess_unknown"])).toBe(true);
    expect(await isIn(chat, "sess_unknown")).toBe(false);
    expect(await isIn(chat, "sess_own")).toBe(true);
    expect(await expectTicket(chat, arrival, [])).toBe(false);
    expect(await isIn(chat, "sess_own")).toBe(true);
  });

  test("someone who never had a ticket isn't asked which session it is", async () => {
    const chat = await gmailChat();
    expect(await isIn(chat, "sess_any")).toBe(true);
    await read(chat, "sess_any");
    await as(chat).query(api.messages.listForThread, { threadId: chat.threadId });
  });

  test("removing the link ends it", async () => {
    const { chat } = await hostChat();
    await chat.t.mutation(internal.hostApps.links.unlink, { issuer: ISSUER, hostUserId: "acme-7" });
    expect(await isIn(chat, "sess_acme")).toBe(false);
    expect(await isIn(chat, "sess_own")).toBe(true);
  });
});
