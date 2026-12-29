import { api } from "../../../convex/_generated/api";
import type { Doc } from "../../../convex/_generated/dataModel";
import { defineArea } from "../lib/cases";
import { fillChat } from "../lib/chat";
import { NOW } from "../lib/world";

const FIRST_PAGE = { numItems: 10, cursor: null };
const SHARE_LINK = "Made for people outside the company: whoever holds the link may open it. shareLinks.test.ts shows what that gives them.";

/** Chats, and the folders they are kept in. */
export const chats = defineArea({
  files: ["threads", "folders", "threadCleanup", "threadDeletion", "appRecords"],

  async seed(ctx, side) {
    const { tag, workspaceId, me, thread } = side;
    const { userId } = me;
    const times = { createdAt: NOW, updatedAt: NOW };
    const addFolder = (name: string, order: number) => ctx.db.insert("folders", { userId, name: `${tag} ${name}`, order, ...times });
    const folder = await addFolder("quotes", 0);
    const otherFolder = await addFolder("repairs", 1);

    const addChat = (title: string, fields: Partial<Doc<"threads">>) =>
      ctx.db.insert("threads", { userId, title: `Walk-in ${title}, ${me.name}`, workspaceId, ...times, ...fields });
    const origin = `https://${tag}.jobs.example`;
    const endpoint = `${origin}/records-mcp`;
    const record = { kind: "job", id: "1042", label: `${tag} Job 1042`, url: `${origin}/jobs/1042` };
    const recordServer = await ctx.db.insert("mcpServers", {
      userId, name: `${tag} Jobs`, url: endpoint, enabled: true, ...times,
    });
    const quiet = await addChat("compressor", {
      folderId: folder,
      appRecord: { kind: "record", value: { ...record, endpoint, serverId: recordServer } },
    });
    const incognito = await addChat("lease", { incognito: true });
    const deleted = await addChat("invoice", { deletedAt: NOW });
    await ctx.db.insert("threadDeletions", { threadId: deleted, attempt: `${tag}-delete`, updatedAt: NOW });
    await ctx.db.patch(thread, { folderId: folder, pinnedAt: NOW, shareId: `${tag}-link` });

    await fillChat(ctx, side, incognito);
    return { folder, otherFolder, quiet, incognito, deleted, recordServer, recordInput: { ...record, endpoint }, ...(await fillChat(ctx, side, thread)) };
  },

  cases: (on) => [
    on.query(api.threads.listForCurrentUser, () => ({})),
    on.query(api.threads.listPage, () => ({ paginationOpts: FIRST_PAGE })),
    on.query(api.threads.listPinnedForCurrentUser, () => ({})),
    on.query(api.threads.listFolderPage, (side) => ({ folderId: side.folder, paginationOpts: FIRST_PAGE })),
    on.query(api.threads.getForCurrentUser, (side) => ({ threadId: side.thread })),
    on.query(api.threads.existsForCurrentUser, (side) => ({ threadId: side.thread }), { acmeGets: (answer) => answer === true }),
    on.query(api.threads.getManyForCurrentUser, (side) => ({ threadIds: [side.thread, side.quiet] })),
    on.query(api.threads.searchTitles, () => ({ query: "walk-in" })),
    on.query(api.threads.runningThreadIds, () => ({})),
    on.query(api.threads.getThreadArtifacts, (side) => ({ threadId: side.thread, sandboxedPreview: true })),
    on.query(api.threads.getThreadArtifacts, (side) => ({ threadId: side.thread }), { when: "from an old tab" }),
    on.mutation(api.threads.updateThread, (side) => ({ threadId: side.thread, title: "Renamed" })),
    on.mutation(api.threads.regenerateTitle, (side) => ({ threadId: side.thread })),
    on.mutation(api.threads.setPinned, (side) => ({ threadId: side.quiet, pinned: true })),
    on.mutation(api.threads.setFolder, (side) => ({ threadId: side.thread, folderId: side.otherFolder })),
    on.mutation(api.threads.setModel, (side) => ({ threadId: side.thread, model: "Fast" })),
    on.mutation(api.threads.deleteThread, (side) => ({ threadId: side.thread }), { when: "from an old tab" }),
    on.mutation(api.threads.deleteThread, (side) => ({ threadId: side.deleted, attempt: `${side.tag}-delete` })),
    on.mutation(api.threadDeletion.start, (side) => ({ threadId: side.thread, attempt: "a", pressedAt: NOW, clock: "laptop" })),
    on.mutation(api.threadDeletion.start, (side) => ({ threadId: side.thread, attempt: "a", pressedAt: NOW }), { when: "from an old tab" }),
    on.mutation(api.threadDeletion.undo, (side) => ({ threadId: side.deleted, pressedAt: NOW, clock: "laptop" })),
    on.mutation(api.threadDeletion.undo, (side) => ({ threadId: side.deleted, pressedAt: NOW }), { when: "from an old tab" }),
    on.mutation(api.threads.purgeIncognito, (side) => ({ threadId: side.incognito }), { when: "one chat" }),
    on.mutation(api.threads.purgeIncognito, (side) => ({ keep: [side.thread] }), { when: "all but the open ones" }),
    on.mutation(api.threads.shareThread, (side) => ({ threadId: side.quiet })),
    on.mutation(api.threads.unshareThread, (side) => ({ threadId: side.thread })),
    on.mutation(api.threads.branchThread, (side) => ({ threadId: side.thread, messageId: side.reply })),
    on.mutation(api.threads.rollbackToMessage, (side) => ({ threadId: side.thread, messageId: side.question })),

    on.query(api.appRecords.preview, (side) => ({ record: side.recordInput })),
    on.mutation(api.appRecords.openFromRecord, (side) => ({ record: side.recordInput, serverId: side.recordServer })),
    on.query(api.appRecords.attachment.forOwner, (side) => ({ threadId: side.quiet })),

    on.query(api.folders.listForCurrentUser, () => ({})),
    on.mutation(api.folders.createFolder, () => ({ name: "Warranty" })),
    on.mutation(api.folders.renameFolder, (side) => ({ folderId: side.folder, name: "Warranty" })),
    on.mutation(api.folders.deleteFolder, (side) => ({ folderId: side.folder })),
    on.mutation(api.folders.reorderFolders, (side) => ({ folderIds: [side.otherFolder, side.folder] })),
  ],

  exempt: {
    "threads:getSharedThread": SHARE_LINK,
    "threads:forkSharedThread": SHARE_LINK,
    "threadCleanup:removeRest": "Internal. Deleting a chat passes that chat, once deleteThread or purgeIncognito has removed it.",
    "threadDeletion:finish": "Internal. Deleting a chat passes that chat, and it only removes one its owner deleted.",
  },
});
