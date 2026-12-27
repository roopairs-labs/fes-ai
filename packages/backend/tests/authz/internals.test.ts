import { describe, expect, test } from "bun:test";

import { api, internal } from "../../convex/_generated/api";
import type { Doc, Id } from "../../convex/_generated/dataModel";
import { mcpServerRevision } from "../../convex/agentKit/binding";
import { as, attempt, cancelScheduled, newBackend, PEOPLE, useAuthzEnv, type Backend } from "./lib/backend";
import { answerOf, EMPTY, mark } from "./lib/cases";
import { ANSWERING, approvalArgs, ATTEMPT, raiseCard, seedChat, type Chat } from "./lib/rows";
import { changes, markersIn, seedWorld, snapshot } from "./lib/world";

/* Internal functions that are handed a person's id and the id of a row. No
   client can call them and they have no session, so each one here checks
   for itself that the row is that person's. */

const MEMBER = PEOPLE.member.subject;
const VICTIM = PEOPLE.victim.subject;

type Rows = { open: Chat; locked: Chat; server: Doc<"mcpServers"> };
type Read = {
  read: (t: Backend, rows: Rows, userId: string) => Promise<unknown>;
  /** Markers the owner's answer carries. */
  shows?: readonly string[];
  /** What anyone else gets. */
  refusal: string;
};

const TRANSCRIPT = ["messages.prompt", "messages.reply"];

/** The victim's rows, read for one person at a time. */
const READS: Readonly<Record<string, Read>> = {
  "compaction:getThreadForCustomer": {
    read: (t, { open: { threadId } }, customerId) =>
      t.query(internal.compaction.getThreadForCustomer, { threadId, customerId }),
    refusal: EMPTY,
  },
  "compaction:getCompactionPayload": {
    read: (t, { open: { threadId } }, customerId) =>
      t.query(internal.compaction.getCompactionPayload, { threadId, customerId }),
    shows: TRANSCRIPT,
    refusal: "Thread not found",
  },
  "memoryIndex:getThreadTranscript": {
    read: (t, { open: { threadId } }, userId) =>
      t.query(internal.memoryIndex.getThreadTranscript, { threadId, userId }),
    shows: TRANSCRIPT,
    refusal: EMPTY,
  },
  "inference:getRequestForStream": {
    read: (t, { open: { streamId } }, userId) =>
      t.query(internal.inference.getRequestForStream, { streamId, userId }),
    shows: ["messages.prompt"],
    refusal: "Stream not found",
  },
  "historySearch:resolveThreadTitles": {
    read: (t, { open }, userId) =>
      t.query(internal.historySearch.resolveThreadTitles, { userId, threadIds: [open.threadId] }),
    shows: ["threads.title"],
    refusal: EMPTY,
  },
  "userMemory:threadTitlesForSources": {
    read: (t, { open }, userId) =>
      t.query(internal.userMemory.threadTitlesForSources, { userId, threadIds: [open.threadId] }),
    shows: ["threads.title"],
    refusal: EMPTY,
  },
  "skillStore:loadSkillText": {
    read: (t, _rows, userId) => t.query(internal.skillStore.loadSkillText, { userId, name: "Superheat" }),
    shows: ["skills.instructions"],
    refusal: EMPTY,
  },
  "artifactData:userServers": {
    read: (t, _rows, userId) => t.query(internal.artifactData.userServers, { userId }),
    shows: ["mcpServers.name", "mcpServers.url"],
    refusal: EMPTY,
  },
  "artifactData:readCachedBinding": {
    read: async (t, { server }, userId) =>
      t.query(internal.artifactData.readCachedBinding, {
        userId,
        serverId: server._id,
        revision: await mcpServerRevision(server),
        scope: mark("artifactBindingCache.scope"),
        bindingId: mark("artifactBindingCache.bindingId"),
        argsKey: mark("artifactBindingCache.argsKey"),
      }),
    shows: ["artifactBindingCache.value"],
    refusal: EMPTY,
  },
  "lockedThreads:turnPreflight": {
    read: (t, { locked: { threadId, replyId } }, userId) =>
      t.query(internal.lockedThreads.turnPreflight, { userId, threadId, assistantId: replyId }),
    refusal: "Thread not found",
  },
};

describe("internal functions handed a person and a row", () => {
  useAuthzEnv("invite_only");

  for (const [key, { read, shows = [], refusal }] of Object.entries(READS)) {
    test(`${key} answers for the row's owner`, async () => {
      const t = newBackend();
      const { rows } = await seedWorld(t);
      const serverId = rows.mcpServers as Id<"mcpServers">;
      const server = await t.run(async (ctx) => {
        await ctx.db.patch(rows.skills as Id<"skills">, { name: "Superheat", status: "approved", enabled: true });
        await ctx.db.patch(rows.skillInstalls as Id<"skillInstalls">, { enabled: true });
        await ctx.db.patch(serverId, { enabled: true });
        return (await ctx.db.get(serverId))!;
      });
      const theirs = { open: await seedChat(t, "victim"), locked: await seedChat(t, "victim", ANSWERING), server };
      const readAs = async (person: "victim" | "member" | "admin" | "owner") => {
        const outcome = await attempt(() => read(t, theirs, PEOPLE[person].subject));
        return { person, answer: answerOf(outcome), shows: [...markersIn(outcome)] };
      };
      const own = await readAs("victim");
      expect(own.answer).toStartWith("returned ");
      expect(own.shows).toEqual(expect.arrayContaining([...shows]));
      for (const person of ["member", "admin", "owner"] as const) {
        expect(await readAs(person)).toEqual({ person, answer: refusal, shows: [] });
      }
    });
  }

  /** The seeded world with one chat of the member's and one of the victim's. */
  async function twoChats(seed: Parameters<typeof seedChat>[2] = {}) {
    const t = newBackend();
    await seedWorld(t);
    return { t, mine: await seedChat(t, "member", seed), theirs: await seedChat(t, "victim", seed) };
  }

  test("a locked turn runs on a reply of the person's own locked chat", async () => {
    const { t, mine, theirs } = await twoChats(ANSWERING);
    const ids = (chat: Chat, reply: Chat) => ({
      userId: MEMBER,
      threadId: chat.threadId,
      assistantId: reply.replyId,
    });
    const preflight = await attempt(() => t.query(internal.lockedThreads.turnPreflight, ids(mine, theirs)));
    expect(answerOf(preflight)).toBe("Message not found");
    const state = (chat: Chat, reply: Chat) =>
      t.query(internal.lockedThreads.turnState, { ...ids(chat, reply), attemptId: ATTEMPT });
    expect(await state(mine, mine)).toBe("ok");
    expect(await state(theirs, theirs)).toBe("denied");
    expect(await state(mine, theirs)).toBe("settled");
  });

  test("a document or visual opens in the person's own chat, for a reply in it", async () => {
    const { t, mine, theirs } = await twoChats();
    const open = async (chat: Chat, reply: Chat) => {
      const row = { threadId: chat.threadId, userId: MEMBER };
      const assistantId = reply.replyId;
      const before = await snapshot(t);
      const document = await attempt(() =>
        t.mutation(internal.documents.openStreamingDocument, { ...row, assistantId, format: "markdown" }),
      );
      const visual = await attempt(() =>
        t.mutation(internal.html.createStreamingHtml, { ...row, kind: "full", createdByMessageId: assistantId }),
      );
      const wrote = changes(before, await snapshot(t)).length > 0;
      return { document: document.kind, visual: visual.kind, wrote };
    };
    for (const [chat, reply] of [[mine, theirs], [theirs, mine], [theirs, theirs]] as const) {
      expect(await open(chat, reply)).toEqual({ document: "error", visual: "error", wrote: false });
    }
    expect(await open(mine, mine)).toEqual({ document: "ok", visual: "ok", wrote: true });
  });

  test("an approval card is raised on the person's own chat, reply and integration", async () => {
    const { t } = await twoChats();
    const mine = await approvalArgs(t, "member");
    const { threadId, assistantId, serverId, serverRevision } = await approvalArgs(t, "victim");
    const raise = (parts: Partial<typeof mine>) =>
      attempt(() => t.mutation(internal.agentApprovals.requestApproval, { ...mine, ...parts }));
    const before = await snapshot(t);
    for (const parts of [{ threadId }, { assistantId }, { threadId, assistantId }, { serverId, serverRevision }]) {
      expect(answerOf(await raise(parts))).toEndWith(" not found");
    }
    expect(changes(before, await snapshot(t))).toEqual([]);
    expect((await raise({})).kind).toBe("ok");
  });

  test("an approval is used by the person who gave it, in the chat it was given in", async () => {
    const { t, theirs } = await twoChats();
    const { assistantId, integration, ...card } = await raiseCard(t, "victim");
    const { approvalId } = card;
    await as(t, "victim").mutation(api.agentApprovals.decideApproval, { approvalId, decision: "approved" });
    await cancelScheduled(t);
    const use = (parts: Partial<typeof card>) =>
      t.mutation(internal.agentApprovals.consumeApproval, { ...card, ...parts });
    expect(await use({ userId: MEMBER })).toBeNull();
    expect(await use({ threadId: theirs.threadId })).toBeNull();
    expect(await use({})).toBe(approvalId);
    const problemFor = (userId: string) =>
      t.mutation(internal.agentApprovals.approvalStillBound, { approvalId, userId });
    expect(await problemFor(MEMBER)).toBe("This request is gone.");
    expect(await problemFor(VICTIM)).toBeNull();
  });
});
