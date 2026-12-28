import { api, internal } from "../../../convex/_generated/api";
import { defineArea } from "../lib/cases";
import { addDocument, addPage, addRunningReply } from "../lib/chat";
import { NOW } from "../lib/world";

const SHARE_LINK = "Made for people outside the company: whoever holds the link may open it. shareLinks.test.ts shows what that gives them.";
const OF_A_TURN = "Internal. A turn passes the row it opened itself, in its own chat.";

const editsOf = (from: string) => [{ find: from, replace: "Mine now" }];
/** The model writes the id. The turn fills in who asked, and in which reply. */
const FROM_THE_MODEL = { ownOnly: ["userId", "assistantId", "streamId"] };
const FROM_THE_TURN = { ownOnly: ["userId"] };
const turnedDown = (answer: unknown) => (answer as { ok: boolean }).ok === false;

/** Documents and visuals, which a reply makes in its chat. */
export const documents = defineArea({
  files: ["documents", "html"],

  async seed(ctx, side) {
    const { tag, workspaceId, me, thread } = side;
    const { audience } = (await ctx.db.get(thread))!;
    const chat = await ctx.db.insert("threads", {
      userId: me.userId, title: `Service report, ${me.name}`, workspaceId, audience, createdAt: NOW, updatedAt: NOW,
    });
    return {
      chat,
      document: await addDocument(ctx, side, chat),
      page: await addPage(ctx, side, chat),
      linkedDocument: await addDocument(ctx, side, chat, { shortId: `${tag}-document` }),
      linkedPage: await addPage(ctx, side, chat, { shortId: `${tag}-visual` }),
      ...(await addRunningReply(ctx, side, chat)),
    };
  },

  cases: (on) => [
    on.query(api.documents.getDocument, (side) => ({ documentId: side.document })),
    on.mutation(api.documents.updateDocumentContent, (side) => ({
      documentId: side.document, content: "Mine now", base: "Check the fan", shownBase: "Check the fan.",
    })),
    on.mutation(api.documents.updateDocumentContent, (side) => ({ documentId: side.document, content: "Mine now" }), { when: "from an old tab" }),
    on.mutation(api.documents.ensureDocumentShareId, (side) => ({ documentId: side.document }), { when: "the first time" }),
    on.mutation(api.documents.ensureDocumentShareId, (side) => ({ documentId: side.linkedDocument }), {
      when: "again", acmeGets: (answer) => (answer as { shortId: string }).shortId === "acme-document",
    }),
    on.mutation(
      internal.documents.openStreamingDocument,
      (side) => ({
        userId: side.me.userId, threadId: side.chat, assistantId: side.running, streamId: side.streamId, format: "code", contentOffset: 4,
      }),
      FROM_THE_TURN,
    ),
    on.mutation(
      internal.documents.openStreamingDocument,
      (side) => ({ userId: side.me.userId, threadId: side.chat, assistantId: side.running, format: "markdown" }),
      { ...FROM_THE_TURN, when: "from an old turn" },
    ),
    on.mutation(
      internal.documents.applyDocumentEdits,
      (side) => ({
        userId: side.me.userId, assistantId: side.running, streamId: side.streamId, threadId: side.chat, documentId: side.document,
        edits: editsOf("Check the fan"), shown: "Check the fan",
      }),
      FROM_THE_MODEL,
    ),
    on.mutation(
      internal.documents.applyDocumentEdits,
      (side) => ({ userId: side.me.userId, documentId: side.document, edits: editsOf("Check the fan") }),
      { ...FROM_THE_MODEL, when: "from an old turn", acmeGets: turnedDown },
    ),

    on.query(api.html.getHtmlArtifact, (side) => ({ htmlId: side.page, sandboxedPreview: true })),
    on.query(api.html.getHtmlArtifact, (side) => ({ htmlId: side.linkedPage }), { when: "from an old tab" }),
    on.mutation(
      internal.html.createStreamingHtml,
      (side) => ({
        userId: side.me.userId, threadId: side.chat, createdByMessageId: side.running, streamId: side.streamId, kind: "full", runtime: "react",
      }),
      FROM_THE_TURN,
    ),
    on.mutation(
      internal.html.createStreamingHtml,
      (side) => ({ userId: side.me.userId, threadId: side.chat, kind: "inline" }),
      { ...FROM_THE_TURN, when: "from an old turn" },
    ),
    on.mutation(
      internal.html.applyHtmlEdits,
      (side) => ({
        userId: side.me.userId, assistantId: side.running, streamId: side.streamId, threadId: side.chat, htmlId: side.page,
        edits: editsOf("Fan"),
      }),
      FROM_THE_MODEL,
    ),
    on.mutation(
      internal.html.applyHtmlEdits,
      (side) => ({ userId: side.me.userId, htmlId: side.page, edits: editsOf("Fan") }),
      { ...FROM_THE_MODEL, when: "from an old turn", acmeGets: turnedDown },
    ),
  ],

  exempt: {
    "documents:getSharedDocument": SHARE_LINK,
    "documents:patchStreamingContent": OF_A_TURN,
    "documents:finalizeDocument": OF_A_TURN,
    "html:getSharedArtifact": SHARE_LINK,
    "html:patchHtmlContent": OF_A_TURN,
    "html:finalizeStreamingHtml": OF_A_TURN,
    "html:failStreamingHtml": OF_A_TURN,
  },
});
