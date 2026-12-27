import { describe, expect, test } from "bun:test";

import { api } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import { LOCKED_CHAT_CHANGED } from "../../convex/lockedThreads";
import { as, cancelScheduled, newBackend, PEOPLE, useAuthzEnv } from "./lib/backend";
import { EMPTY, NOTHING, observe } from "./lib/cases";
import {
  ANSWERING,
  ATTEMPT,
  copyFor,
  LOCK,
  LOCKED,
  SEALED,
  sealedBodies,
  seedChat,
  type Chat,
  type ChatSeed,
} from "./lib/rows";
import { seedWorld } from "./lib/world";

/* Calls that name two things at once: a chat and one of its messages, or a
   chat and a folder, an integration, a skill. Both have to be the caller's.
   When either is someone else's the call is refused, or leaves that part
   out, and writes nothing of theirs. */

type Mixed = {
  key: string;
  /** What this case adds over another case for the same function. */
  name?: string;
  /** How both chats are seeded, so that each one's parts suit the call. */
  seed?: ChatSeed;
  /** `chat` is the chat the call names. `part` is where its other ids come from. */
  args: (chat: Chat, part: Chat) => Record<string, unknown>;
  /** What the call does when both are the caller's. */
  changes: readonly string[];
  /** How a part from someone else's chat is refused. */
  refusal?: string;
};

const lockedEdit = (chat: Chat, prompt: Chat, reply: Chat) => ({
  threadId: chat.threadId,
  messageId: prompt.promptId,
  content: SEALED,
  attempts: true,
  transcriptRevision: 0,
  promptUpdatedAt: prompt.at,
  replyId: reply.replyId,
  replyUpdatedAt: reply.at + 1,
});

const MIXED: readonly Mixed[] = [
  {
    key: "threads:branchThread",
    args: (chat, part) => ({ threadId: chat.threadId, messageId: part.replyId }),
    changes: ["messages: added", "threads: added"],
  },
  {
    key: "threads:rollbackToMessage",
    args: (chat, part) => ({ threadId: chat.threadId, messageId: part.promptId }),
    changes: ["messages: removed"],
  },
  {
    key: "messages:updateUserMessage",
    args: (chat, part) => ({ threadId: chat.threadId, messageId: part.promptId, content: "And the freezer?" }),
    changes: ["messages: changed"],
  },
  {
    key: "messages:prepareAssistantRetryFromUser",
    args: (chat, part) => ({ threadId: chat.threadId, userMessageId: part.promptId }),
    changes: ["messages: changed"],
  },
  {
    key: "messages:resetAssistantMessage",
    args: (chat, part) => ({ threadId: chat.threadId, messageId: part.replyId }),
    changes: ["messages: changed"],
  },
  {
    key: "messages:answerQuestionPhase",
    seed: { reply: { phases: [{ kind: "question" }] } },
    args: (chat, part) => ({
      threadId: chat.threadId,
      messageId: part.replyId,
      answers: [{ id: "model", text: "Hoshizaki" }],
    }),
    changes: ["messages: changed"],
  },
  {
    key: "messages:updateAssistantMessage",
    seed: { reply: { status: "streaming" } },
    args: (chat, part) => ({ threadId: chat.threadId, messageId: part.replyId, status: "stopped" }),
    changes: ["messages: changed"],
  },
  {
    key: "lockedThreads:finishLockedTurn",
    seed: ANSWERING,
    args: (chat, part) => ({
      threadId: chat.threadId,
      assistantId: part.replyId,
      content: SEALED,
      status: "complete",
      attemptId: ATTEMPT,
    }),
    changes: ["messages: changed"],
  },
  {
    key: "lockedThreads:resetLockedTurn",
    seed: LOCKED,
    args: (chat, part) => ({
      threadId: chat.threadId,
      assistantId: part.replyId,
      attempts: true,
      transcriptRevision: 0,
    }),
    changes: ["messages: changed"],
  },
  {
    key: "lockedThreads:editLockedMessage",
    seed: LOCKED,
    args: (chat, part) => lockedEdit(chat, part, part),
    changes: ["messages: changed"],
  },
  {
    key: "lockedThreads:editLockedMessage",
    name: "the reply that follows the edited message",
    seed: LOCKED,
    args: (chat, part) => lockedEdit(chat, chat, part),
    changes: ["messages: changed"],
    refusal: LOCKED_CHAT_CHANGED,
  },
  {
    key: "lockedThreads:beatLockedTurn",
    seed: ANSWERING,
    args: (chat, part) => ({ threadId: chat.threadId, assistantId: part.replyId }),
    changes: ["messages: changed"],
    refusal: EMPTY,
  },
];

for (const mode of ["invite_only", "public"] as const) {
  describe(`a chat and one of its messages (${mode})`, () => {
    useAuthzEnv(mode);

    for (const { key, name, seed, args, changes, refusal = "Message not found" } of MIXED) {
      test(name ? `${key}: ${name}` : key, async () => {
        const t = newBackend();
        await seedWorld(t);
        const mine = await seedChat(t, "member", seed);
        const theirs = await seedChat(t, "victim", seed);
        const call = (chat: Chat, part: Chat) => observe(t, "member", key, args(chat, part));

        expect(await call(mine, theirs)).toMatchObject({ answer: refusal, did: NOTHING });
        expect(await call(theirs, mine)).toMatchObject({ answer: "Thread not found", did: NOTHING });
        expect(await call(theirs, theirs)).toMatchObject({ answer: "Thread not found", did: NOTHING });
        const own = await call(mine, mine);
        expect(own).toMatchObject({ worked: true, did: { changes: expect.arrayContaining([...changes]) } });
      });
    }
  });

  describe(`a chat and something else (${mode})`, () => {
    useAuthzEnv(mode);

    /** The seeded world, plus a chat, folder, integration and skill of the member's own. */
    async function setup() {
      const t = newBackend();
      const world = await seedWorld(t);
      const theirs = {
        chat: await seedChat(t, "victim"),
        folder: world.rows.folders as Id<"folders">,
        server: world.rows.mcpServers as Id<"mcpServers">,
        skill: world.rows.skillInstalls as Id<"skillInstalls">,
      };
      await t.run(async (ctx) => {
        await ctx.db.patch(theirs.server, { enabled: true });
        await ctx.db.patch(theirs.skill, { enabled: true });
      });
      const mine: typeof theirs = {
        chat: await seedChat(t, "member"),
        folder: await copyFor(t, world, "folders", "member"),
        server: await copyFor(t, world, "mcpServers", "member", { enabled: true }),
        skill: await copyFor(t, world, "skillInstalls", "member", { enabled: true }),
      };
      return { t, mine, theirs, acme: world.acme, member: as(t, "member") };
    }

    test("a chat goes into the caller's own folder", async () => {
      const { t, mine, theirs } = await setup();
      const move = ({ threadId }: Chat, folderId: Id<"folders">) =>
        observe(t, "member", "threads:setFolder", { threadId, folderId });
      expect(await move(mine.chat, theirs.folder)).toMatchObject({ answer: "Folder not found", did: NOTHING });
      expect(await move(theirs.chat, mine.folder)).toMatchObject({ answer: "Thread not found", did: NOTHING });
      expect((await move(mine.chat, mine.folder)).did.changes).toEqual(["threads: changed"]);
    });

    test("reordering folders moves the caller's own", async () => {
      const { t, mine, theirs, member } = await setup();
      const orderOf = async (id: Id<"folders">) => (await t.run((ctx) => ctx.db.get(id)))?.order;
      const before = await orderOf(theirs.folder);
      await member.mutation(api.folders.reorderFolders, { folderIds: [mine.folder, theirs.folder, mine.folder] });
      expect([await orderOf(mine.folder), await orderOf(theirs.folder)]).toEqual([2, before]);
    });

    test("a message mentions the caller's own integrations and skills", async () => {
      const { t, mine, theirs, member } = await setup();
      const { userMessageId } = await member.mutation(api.messages.sendUserMessage, {
        content: "Use these",
        integrations: [theirs.server, mine.server].map((serverId) => ({ serverId, name: "x" })),
        skills: [theirs.skill, mine.skill].map((installId) => ({ installId, name: "x" })),
      });
      await cancelScheduled(t);
      const row = await t.run((ctx) => ctx.db.get(userMessageId));
      expect(row?.integrations?.map((mention) => mention.serverId)).toEqual([mine.server]);
      expect(row?.skills?.map((mention) => mention.installId)).toEqual([mine.skill]);
    });

    test("a service card is looked up in the caller's own chat", async () => {
      const { t, mine, theirs, acme } = await setup();
      const look = ({ threadId }: Chat) =>
        observe(t, "member", "serviceRequests/requests:cardAttempt", {
          workspaceId: acme,
          expectedCreator: PEOPLE.member.subject,
          threadId,
          savedPhase: '["message",0]',
          source: "fes",
          companyId: "bay-cold",
        });
      expect(await look(theirs.chat)).toMatchObject({ answer: EMPTY, did: NOTHING });
      expect((await look(mine.chat)).value).toMatchObject({ receipt: false });
    });

    test("sealing or opening a chat writes only its own messages", async () => {
      const { t, mine, theirs, member } = await setup();
      const { threadId } = mine.chat;
      const { promptId, at } = theirs.chat;
      const theirPrompt = () => t.run((ctx) => ctx.db.get(promptId));
      const before = await theirPrompt();
      const bodies = async () => [
        ...(await sealedBodies(t, threadId)),
        { messageId: promptId, content: "Overwritten", updatedAt: at },
      ];
      const locking = { threadId, lock: LOCK, lockedTitle: SEALED, bodies: await bodies() };
      await member.mutation(api.lockedThreads.lockThread, locking);
      expect(await theirPrompt()).toEqual(before);
      await member.mutation(api.lockedThreads.removeLock, { threadId, title: "Open", bodies: await bodies() });
      expect(await theirPrompt()).toEqual(before);
    });
  });
}
