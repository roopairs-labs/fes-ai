import { api } from "../../../convex/_generated/api";
import { defineArea } from "../lib/cases";
import { addFile, fillChat, photo } from "../lib/chat";
import { NOW } from "../lib/world";

const PAGE = { numItems: 10, cursor: null };
const TEXT = "And if it reads 60F?";
const OPTIONS = { thinking: false, search: false, model: "Auto" } as const;

/** What people say in a chat, what the replies say, and what waits its turn. */
export const messages = defineArea({
  files: ["messages", "messageQueue"],

  async seed(ctx, side) {
    const { tag, workspaceId, me, thread } = side;
    const own = { userId: me.userId, createdAt: NOW, updatedAt: NOW };
    const { audience } = (await ctx.db.get(thread))!;
    const addChat = (title: string) => ctx.db.insert("threads", { ...own, title: `${title}, ${me.name}`, workspaceId, audience });
    const chat = await addChat("Ice machine");
    const idleChat = await addChat("Fryer");

    const skillId = await ctx.db.insert("skills", {
      ...own, name: `${tag} checklists`, instructions: "Ask for the model number.", enabled: true, status: "approved",
    });
    const mentions = {
      integrations: [{
        serverId: await ctx.db.insert("mcpServers", { ...own, name: `${tag} books`, url: `https://books.${tag}.test`, enabled: true }),
        name: "Books",
      }],
      skills: [{ installId: await ctx.db.insert("skillInstalls", { ...own, skillId, enabled: true }), name: "Checklists" }],
    };
    const agent = await ctx.db.insert("agents", {
      ...own, version: 1, name: `${tag} dispatcher`, instructions: "Keep it short.", tools: { builtin: [], integrations: [] },
      skills: [], permissions: { mode: "read_only" }, trigger: { kind: "chat" },
    });

    const queuedAs = `queued-send-from-${tag}`;
    const waiting = await ctx.db.insert("queuedMessages", {
      threadId: chat, userId: me.userId, content: `Then the drain, says ${tag}.`, clientSendId: queuedAs, createdAt: NOW, ...mentions,
      attachments: [photo(await addFile(ctx, side, `Drain at ${tag}`, []))],
    });
    const draft = [photo(await addFile(ctx, side, `Not sent yet by ${tag}`, []))];
    return { chat, idleChat, ...mentions, agent, queuedAs, waiting, draft, ...(await fillChat(ctx, side, chat)) };
  },

  cases: (on) => [
    on.query(api.messages.listForThread, (side) => ({ threadId: side.chat })),
    on.query(api.messages.listPage, (side) => ({ threadId: side.chat, paginationOpts: PAGE })),
    on.query(api.messages.listAttachmentsPage, (side) => ({ threadId: side.chat, paginationOpts: PAGE })),
    on.query(api.messages.recentUsage, () => ({})),
    on.query(api.messages.recentUsage, () => ({ limit: 5 }), { when: "a few" }),
    on.query(api.messages.getStreamBody, (side) => ({ streamId: side.streamId }), {
      acmeGets: (answer) => (answer as { text: string }).text === "Then the motor at acme",
    }),
    on.mutation(api.messages.generateAttachmentUploadUrl, () => ({})),
    on.mutation(
      api.messages.sendUserMessage,
      (side) => ({ threadId: side.chat, content: TEXT, clientSendId: "a-new-send", typed: true }),
      { when: "in a chat" },
    ),
    on.mutation(
      api.messages.sendUserMessage,
      (side) => ({ threadId: side.chat, content: TEXT, clientSendId: side.sentAs }),
      { when: "repeating a send" },
    ),
    on.mutation(
      api.messages.sendUserMessage,
      (side) => ({ content: TEXT, attachments: side.draft, options: OPTIONS }),
      { when: "a new chat with a file" },
    ),
    on.mutation(
      api.messages.sendUserMessage,
      (side) => ({ content: TEXT, integrations: side.integrations, skills: side.skills }),
      { when: "a new chat that names an app and a skill" },
    ),
    on.mutation(
      api.messages.sendUserMessage,
      (side) => ({ content: TEXT, agentId: side.agent, incognito: true }),
      { when: "a new chat with an agent" },
    ),
    on.mutation(api.messages.updateUserMessage, (side) => ({ threadId: side.chat, messageId: side.question, content: TEXT })),
    on.mutation(
      api.messages.updateUserMessage,
      (side) => ({
        threadId: side.chat, messageId: side.question, content: TEXT, integrations: side.integrations, skills: side.skills,
      }),
      { when: "that names an app and a skill" },
    ),
    on.mutation(api.messages.prepareAssistantRetryFromUser, (side) => ({ threadId: side.chat, userMessageId: side.question })),
    on.mutation(api.messages.resetAssistantMessage, (side) => ({ threadId: side.chat, messageId: side.reply })),
    on.mutation(
      api.messages.resetAssistantMessage,
      (side) => ({ threadId: side.chat, messageId: side.reply, onDefaultModel: "Auto" }),
      { when: "moving it to the default model" },
    ),
    on.mutation(api.messages.answerQuestionPhase, (side) => ({
      threadId: side.chat, messageId: side.reply, answers: [{ id: "fan", text: "No" }],
    })),
    on.mutation(api.messages.updateAssistantMessage, (side) => ({
      threadId: side.chat, messageId: side.running, streamId: side.streamId, content: "Then the", status: "stopped",
    })),
    on.mutation(
      api.messages.updateAssistantMessage,
      (side) => ({ threadId: side.chat, messageId: side.running, status: "stopped" }),
      { when: "from an old tab" },
    ),

    on.query(api.messageQueue.listForThread, (side) => ({ threadId: side.chat })),
    on.mutation(
      api.messageQueue.enqueue,
      (side) => ({ threadId: side.chat, content: TEXT, attachments: side.draft, clientSendId: "a-new-send", typed: true }),
      { when: "with a file" },
    ),
    on.mutation(
      api.messageQueue.enqueue,
      (side) => ({ threadId: side.chat, content: TEXT, integrations: side.integrations, skills: side.skills, options: OPTIONS }),
      { when: "that names an app and a skill" },
    ),
    on.mutation(
      api.messageQueue.enqueue,
      (side) => ({ threadId: side.chat, content: TEXT, clientSendId: side.queuedAs }),
      { when: "repeating a send" },
    ),
    on.mutation(
      api.messageQueue.enqueue,
      (side) => ({ threadId: side.idleChat, content: TEXT }),
      { when: "with nothing ahead of it" },
    ),
    on.mutation(api.messageQueue.remove, (side) => ({ queuedId: side.waiting })),
  ],

  exempt: {
    "messageQueue:drain": "Internal. Whatever ends a reply calls it for that chat, and the cases that stop one run it.",
  },
});
