import { api, internal } from "../../../convex/_generated/api";
import { defineArea } from "../lib/cases";
import { addFile, photo } from "../lib/chat";
import { NOW } from "../lib/world";

const OF_THE_CALLER = "Internal. Takes no arguments, looks only at its own caller, and runs in the download cases.";

/** Files people attach: read as text, turned from speech into words, and downloaded from a chat. */
export const attachments = defineArea({
  files: ["attachmentMarkdown", "transcription", "sharing/viewer"],

  async seed(ctx, side) {
    const { company, tag, workspaceId, me, admin, thread } = side;
    const { audience } = (await ctx.db.get(thread))!;
    const own = { userId: me.userId, createdAt: NOW, updatedAt: NOW };
    const chat = await ctx.db.insert("threads", { ...own, title: `Nameplate, ${me.name}`, workspaceId, audience });
    const sent = await ctx.db.insert("messages", {
      ...own, threadId: chat, role: "user", content: `Here is the nameplate, says ${tag}.`,
      attachments: [photo(await addFile(ctx, side, `Nameplate at ${tag}`, [chat]))],
    });
    // Everyone gets 60 downloads a minute. Acme's admin has none left, and the others there have one.
    const hasDownloaded = (userId: string, count: number) => ctx.db.insert("sharingDownloadWindows", { userId, windowStart: NOW, count });
    if (tag === "acme") await hasDownloaded(admin.userId, 60);
    await hasDownloaded(me.userId, company === "Acme" ? 59 : 1);
    const notSentYet = {
      partsList: await addFile(ctx, side, `part,site\nfan motor,${tag}\n`, []),
      clip: await addFile(ctx, side, `Someone speaking at ${tag}`, []),
    };
    return { sent, ...notSentYet };
  },

  cases: (on) => [
    on.route("GET /sharing/attachment", (side) => ({ messageId: side.sent, attachmentId: "photo" }), {
      acmeGets: (answer) => (answer as { body: string }).body === "Nameplate at acme",
    }),
    on.route("HEAD /sharing/attachment", (side) => ({ messageId: side.sent, attachmentId: "photo" }), {
      when: "without the file itself", acmeGets: (answer) => (answer as { status: number }).status === 200,
    }),
    on.query(internal.sharing.viewer.attachmentGrant, (side) => ({ messageId: side.sent, attachmentId: "photo" })),
    on.action(api.attachmentMarkdown.convert, (side) => ({ storageId: side.partsList, name: "parts.csv" }), {
      acmeGets: (answer) => JSON.stringify(answer).includes("| acme |"),
    }),
    // It gets as far as sending the clip off.
    on.action(api.transcription.transcribe, (side) => ({ clip: side.clip, mimeType: "audio/webm" }), {
      acmeIsRefused: "makes no network calls",
    }),
  ],

  exempt: {
    "sharing/viewer:downloadCaller": OF_THE_CALLER,
    "sharing/viewer:hasDownloadSlot": OF_THE_CALLER,
    "sharing/viewer:takeDownloadSlot": OF_THE_CALLER,
  },
});
