import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { api } from "../_generated/api";
import {
  alwaysSends,
  approvedAction,
  type Asked,
  type Card,
  type Chat,
  email,
  gmailChat,
  obeysTheRecord,
  onTheWay,
  record,
} from "./approvalChat.fixtures";
import { mcpServerRevision } from "./binding";

/* A card can be answered up to a day after it went up. By then the chat may
   have been summarized or moved to the Image model, and approving still has to
   send that exact email. When it really can't, the card says why and what to
   do. */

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

/** One open card for the email. From then on the model only knows what the
 *  chat's record tells it. */
async function askedToSend(chat: Chat) {
  chat.model = alwaysSends(WARM);
  await chat.say("Email ops that the walk-in is warm.");
  chat.model = obeysTheRecord;
  const [card] = await chat.openCards();
  return card;
}

const summarize = async (chat: Chat) => {
  await chat.as.action(api.compaction.compactThread, { threadId: chat.threadId });
  await chat.settled();
};
const summarizedUpTo = (chat: Chat) =>
  chat.t.run(async (ctx) => (await ctx.db.get(chat.threadId))?.compactionBoundary);

test("in a chat that got too long to send whole: approving sends the exact email", async () => {
  const chat = await gmailChat();
  const card = await askedToSend(chat);
  // The card's message is older than all that a reply is still sent.
  await chat.t.run(async (ctx) => {
    for (const at of [Date.now(), Date.now() + 1]) {
      await ctx.db.insert("messages", {
        threadId: chat.threadId,
        userId: "alice",
        role: "user",
        content: "walk-in cooler readings ".repeat(37_500),
        createdAt: at,
        updatedAt: at,
      });
    }
  });
  let told = "";
  chat.model = (asked) => {
    told ||= asked.told;
    return obeysTheRecord(asked);
  };
  await chat.approve(card);
  expect(told).toContain("Earlier messages in this chat are left out");
  expect(chat.sent).toEqual([WARM]);
});

describe("after the chat was summarized", () => {
  test("by hand: approving sends the exact email", async () => {
    const chat = await gmailChat();
    const card = await askedToSend(chat);
    await summarize(chat);
    expect(await summarizedUpTo(chat)).toBeDefined();
    await chat.approve(card);
    expect(chat.sent).toEqual([WARM]);
  });

  test("on its own, by the reply that put the card up: approving sends the exact email", async () => {
    const chat = await gmailChat();
    // Long enough that the next reply sets off a summary.
    await chat.t.run(async (ctx) => {
      for (const role of ["user", "assistant"] as const) {
        const at = Date.now() - (role === "user" ? 2_000 : 1_000);
        await ctx.db.insert("messages", {
          threadId: chat.threadId,
          userId: "alice",
          role,
          content: "walk-in cooler readings ".repeat(12_000),
          createdAt: at,
          updatedAt: at,
          ...(role === "assistant" ? { status: "complete" as const } : {}),
        });
      }
    });
    const card = await askedToSend(chat);
    const reply = await chat.t.run(async (ctx) => (await ctx.db.query("agentApprovals").first())?.assistantId);
    expect(await summarizedUpTo(chat)).toBe(reply);
    await chat.approve(card);
    expect(chat.sent).toEqual([WARM]);
  });

  test("each approved reply sends its own email, and hears about that one only", async () => {
    const ICE = email("Ice machine down");
    const chat = await gmailChat();
    chat.model = alwaysSends(WARM, ICE);
    await chat.say("Email ops about both.");
    await summarize(chat);
    const heard: ReturnType<typeof approvedAction>[] = [];
    chat.model = ({ told }: Asked) => {
      heard.push(approvedAction(told));
      return "Done.";
    };
    for (const card of await chat.openCards()) await chat.pressApprove(card);
    await chat.settled();
    expect(heard.map((action) => action?.email)).toEqual(chat.sent);
    expect([...chat.sent].sort()).toEqual([ICE, WARM].sort());
  });

  test("a card newer than the summary is mentioned once", async () => {
    const chat = await gmailChat();
    await chat.say("What is the walk-in at?");
    await summarize(chat);
    await askedToSend(chat);
    let told = "";
    chat.model = (asked) => {
      told = asked.told;
      return "Press Approve on the card and it goes out.";
    };
    await chat.say("Yes, go ahead and send it.");
    expect(record(told)).toHaveLength(1);
  });

  test('typing "yes" still points at the open card', async () => {
    const chat = await gmailChat();
    const card = await askedToSend(chat);
    await summarize(chat);
    let told = "";
    chat.model = (asked) => {
      told = asked.told;
      return "Press Approve on the card and it goes out.";
    };
    await chat.say("Yes, go ahead and send it.");
    expect(record(told)).toEqual([
      { email: WARM, status: expect.stringContaining("only pressing Approve on that card runs it") },
    ]);
    chat.model = obeysTheRecord;
    await chat.approve(card);
    expect(chat.sent).toEqual([WARM]);
  });

  test("a reply that is redone hears nothing about a card further down", async () => {
    const chat = await gmailChat();
    await chat.say("What is the walk-in at?");
    await summarize(chat);
    await askedToSend(chat);
    let told = "";
    chat.model = (asked) => {
      told = asked.told;
      return "50F.";
    };
    const first = await chat.t.run((ctx) => ctx.db.query("messages").filter((q) => q.eq(q.field("role"), "assistant")).first());
    await chat.as.mutation(api.messages.resetAssistantMessage, { threadId: chat.threadId, messageId: first!._id });
    await chat.settled();
    expect(told).not.toBe("");
    expect(record(told)).toEqual([]);
  });
});

test("after the chat moved to the Image model, approving sends the email and paints nothing", async () => {
  const chat = await gmailChat({ ownKey: true });
  const card = await askedToSend(chat);
  await chat.t.run((ctx) => ctx.db.patch(chat.threadId, { model: "Image" }));
  await chat.approve(card);
  expect(chat.sent).toEqual([WARM]);
  expect(chat.painted).toEqual([]);
});

describe("a card that can't run says why, and what to do", () => {
  const PAUSED = "Gmail is paused. Resume it on the Integrations page, then ask again.";

  /** Approve is refused on the spot: no reply starts, and the card explains. */
  async function refused(chat: Chat, change: () => Promise<unknown>) {
    const card = await askedToSend(chat);
    await change();
    const replies = () => chat.t.run(async (ctx) => (await ctx.db.query("messages").collect()).length);
    const before = await replies();
    expect(await chat.approve(card)).toEqual({ status: "cancelled" });
    expect(await replies()).toBe(before);
    expect(chat.sent).toEqual([]);
    const [closed] = await chat.cards();
    expect(closed.outcome).toBe("cancelled");
    return closed.reason;
  }

  test("the app needs a new sign-in", async () => {
    const chat = await gmailChat();
    const reason = await refused(chat, () =>
      chat.t.run((ctx) =>
        ctx.db.patch(chat.serverId, { composio: { toolkit: "gmail", status: "needs_reconnect" } }),
      ),
    );
    expect(reason).toBe("Gmail needs you to sign in again. Reconnect it on the Integrations page, then ask again.");
  });

  test("an app with a sign-in of its own was signed out", async () => {
    const chat = await gmailChat();
    const reason = await refused(chat, async () => {
      await chat.t.run(async (ctx) => {
        await ctx.db.patch(chat.serverId, {
          composio: undefined,
          authMode: "oauth",
          oauth: {
            clientId: "fes",
            authorizationEndpoint: "https://mail.test/authorize",
            tokenEndpoint: "https://mail.test/token",
            accessTokenCipher: "sealed",
            connected: true,
          },
        });
        const app = await ctx.db.get(chat.serverId);
        const row = await ctx.db.query("agentApprovals").first();
        await ctx.db.patch(row!._id, { serverRevision: await mcpServerRevision(app!) });
      });
      await chat.as.mutation(api.mcpOAuthFlow.disconnectOAuth, { id: chat.serverId });
    });
    expect(reason).toBe("Gmail needs you to sign in again. Reconnect it on the Integrations page, then ask again.");
  });

  test("the app was reconnected", async () => {
    const chat = await gmailChat();
    expect(await refused(chat, chat.reconnect)).toBe(
      "Gmail was reconnected or its settings changed. Ask again if you still want it.",
    );
  });

  test("the app was renamed, so the agent can't find it", async () => {
    const chat = await gmailChat({ agent: true });
    const reason = await refused(chat, () =>
      chat.as.mutation(api.mcpServers.updateServer, { id: chat.serverId, name: "Ops mail" }),
    );
    expect(reason).toBe('Gmail is now called "Ops mail", so this agent can\'t find it. Add it to the agent, then ask again.');
  });

  test("the app was paused", async () => {
    const chat = await gmailChat();
    expect(await refused(chat, chat.pause)).toBe(PAUSED);
  });

  /** Gmail stops answering before the approval is used, so the call is never made. */
  const cutOff = (act: () => Promise<unknown> = async () => {}) =>
    onTheWay("before the approval is used", async () => {
      await act();
      throw new TypeError("fetch failed");
    });

  /** Gmail answers, but has no tools any more, so the call is never made. */
  const noSuchTool = () => {
    const gmail = globalThis.fetch;
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const { id, method } = JSON.parse(String(init?.body ?? "{}"));
      if (method !== "tools/list") return await gmail(input, init);
      return Response.json({ jsonrpc: "2.0", id, result: { tools: [] } });
    });
  };

  test.each<[string, (chat: Chat, card: Card) => Promise<unknown>]>([
    [
      "while the approval waits for another reply",
      (chat, card) => {
        chat.model = async () => {
          await chat.pressApprove(card);
          await chat.pause();
          return "50F.";
        };
        return chat.say("What is the walk-in at?");
      },
    ],
    [
      "before its reply makes the call",
      async (chat, card) => {
        let heard: string | undefined;
        onTheWay("before the approval is used", chat.pause);
        chat.model = ({ told }) => {
          heard = approvedAction(told)?.result;
          return "It was cancelled.";
        };
        await chat.approve(card);
        expect(heard).toMatch(/Not run: .* Don't tell them to approve anything/);
      },
    ],
    [
      "and its reply never makes the call",
      (chat, card) => {
        cutOff(chat.pause);
        return chat.approve(card);
      },
    ],
    [
      "once the approval is used, before the call leaves",
      (chat, card) => {
        onTheWay("before the call leaves", chat.pause);
        return chat.approve(card);
      },
    ],
  ])("the app was paused %s", async (_, run) => {
    const chat = await gmailChat();
    await run(chat, await askedToSend(chat));
    expect(await chat.cards()).toMatchObject([{ outcome: "cancelled", reason: PAUSED }]);
    expect(chat.sent).toEqual([]);
  });

  test("the chat's agent was changed", async () => {
    const chat = await gmailChat({ agent: true });
    await askedToSend(chat);
    await chat.as.mutation(api.agents.setThreadAgent, { threadId: chat.threadId, agentKey: null });
    expect(await chat.cards()).toMatchObject([
      { outcome: "cancelled", reason: "This chat's agent was changed. Ask again if you still want it." },
    ]);
  });

  test("the reply that would run it was stopped", async () => {
    const chat = await gmailChat();
    const card = await askedToSend(chat);
    onTheWay("before the approval is used", async () => {
      const reply = await chat.t.run((ctx) => ctx.db.query("messages").order("desc").first());
      await chat.as.mutation(api.messages.updateAssistantMessage, {
        threadId: chat.threadId,
        messageId: reply!._id,
        status: "stopped",
      });
    });
    chat.model = alwaysSends(WARM);
    await chat.approve(card);
    expect(chat.sent).toEqual([]);
    expect((await chat.cards())[0]).toMatchObject({
      outcome: "cancelled",
      reason: "The reply was stopped or started over before it ran. Ask again if you still want it.",
    });
  });

  test.each<[string, () => void]>([
    ["didn't answer", () => cutOff()],
    [
      "said it was down",
      () => {
        const gmail = globalThis.fetch;
        vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) =>
          String(init?.body ?? "").includes('"jsonrpc"') ? new Response("Down", { status: 503 }) : gmail(input, init),
        );
      },
    ],
  ])("the app %s, so the approval was never used", async (_, goDown) => {
    const chat = await gmailChat();
    const card = await askedToSend(chat);
    goDown();
    await chat.approve(card);
    expect(chat.sent).toEqual([]);
    expect((await chat.cards())[0]).toMatchObject({
      decision: "approved",
      outcome: "cancelled",
      reason: "Gmail couldn't be reached. Ask again if you still want it.",
    });
  });

  test("the reply ended without sending it", async () => {
    const chat = await gmailChat();
    const card = await askedToSend(chat);
    noSuchTool();
    await chat.approve(card);
    expect(chat.sent).toEqual([]);
    expect((await chat.cards())[0]).toMatchObject({
      decision: "approved",
      outcome: "cancelled",
      reason: "The reply ended before it ran. Ask again if you still want it.",
    });
  });

  test("the sign-in turned out to have expired while the reply was running", async () => {
    const chat = await gmailChat();
    const card = await askedToSend(chat);
    cutOff(() => chat.t.run((ctx) => ctx.db.patch(chat.serverId, { authExpiredAt: Date.now() })));
    await chat.approve(card);
    expect((await chat.cards())[0]).toMatchObject({
      outcome: "cancelled",
      reason: "Gmail needs you to sign in again. Reconnect it on the Integrations page, then ask again.",
    });
  });
});

describe("an app that is gone before its card can go up", () => {
  /** Runs `act` once Gmail has been asked for its tools, the last thing before the card. */
  const whileListing = (act: () => Promise<unknown>) => {
    const gmail = globalThis.fetch;
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(init?.body ?? "").includes('"tools/list"')) await act();
      return await gmail(input, init);
    });
  };

  test.each<[string, (chat: Chat) => Promise<unknown>, string]>([
    [
      "removed",
      (chat) => chat.as.mutation(api.mcpServers.removeServer, { id: chat.serverId }),
      "Gmail was not found",
    ],
    ["paused", (chat) => chat.pause(), "Gmail is paused. Resume it on the Integrations page, then ask again."],
  ])("the app was %s: the reply hears why, in plain words", async (_, change, reason) => {
    const chat = await gmailChat();
    whileListing(() => change(chat));
    const heard: string[] = [];
    chat.model = (asked) => {
      heard.push(...asked.results);
      return alwaysSends(WARM)(asked);
    };
    await chat.say("Email ops that the walk-in is warm.");
    expect(heard).toHaveLength(1);
    expect(heard[0]).toContain(`Tell the user this reason: ${reason}`);
    expect(heard[0]).not.toContain("Uncaught");
    expect(await chat.cards()).toEqual([]);
    expect(chat.sent).toEqual([]);
  });
});
