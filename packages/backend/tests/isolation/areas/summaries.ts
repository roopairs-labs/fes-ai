import { api, internal } from "../../../convex/_generated/api";
import { defineArea } from "../lib/cases";
import { NOW } from "../lib/world";

const OF_A_RUN = "Internal. A summary run passes its own chat, after compactThread or the end of a reply started it.";

/** Summaries of long chats. */
export const summaries = defineArea({
  files: ["compaction"],

  async seed(ctx, { tag, workspaceId, me, thread }) {
    const { audience } = (await ctx.db.get(thread))!;
    const own = { userId: me.userId, updatedAt: NOW };
    const chat = await ctx.db.insert("threads", { ...own, title: `Long night, ${me.name}`, workspaceId, audience, createdAt: NOW });
    const say = (role: "user" | "assistant", content: string, createdAt: number) =>
      ctx.db.insert("messages", { ...own, threadId: chat, role, content, status: "complete", createdAt });
    await say("user", `It started at ten, says ${tag}.`, NOW - 4);
    const covered = await say("assistant", `Check the breaker, ${tag}.`, NOW - 3);
    await say("user", `It tripped twice, says ${tag}.`, NOW - 2);
    await say("assistant", `Then the compressor, ${tag}.`, NOW - 1);
    await ctx.db.patch(chat, { compactionBoundary: covered, compactionStatus: "ready", compactionUpdatedAt: NOW });
    await ctx.db.insert("threadCompaction", { threadId: chat, summary: `The breaker at ${tag}.` });
    return { chat };
  },

  cases: (on) => [
    on.action(api.compaction.compactThread, (side) => ({ threadId: side.chat })),
    on.query(internal.compaction.getThreadForCustomer, (side) => ({ customerId: side.me.userId, threadId: side.chat }), {
      ownOnly: ["customerId"], acmeGets: (answer) => answer !== null,
    }),
    on.query(internal.compaction.getCompactionPayload, (side) => ({ customerId: side.me.userId, threadId: side.chat }), {
      ownOnly: ["customerId"],
    }),
    on.query(
      internal.compaction.getCompactionPayload,
      (side) => ({ customerId: side.me.userId, threadId: side.chat, startedAt: NOW }),
      { ownOnly: ["customerId"], when: "for one run" },
    ),
  ],

  exempt: {
    "compaction:markCompacting": "Internal. compactThread asks getThreadForCustomer whose chat it is first.",
    "compaction:maybeScheduleCompaction": "Internal. The end of a reply passes that reply's own chat.",
    "compaction:runCompaction": OF_A_RUN,
    "compaction:applyCompactionResult": OF_A_RUN,
    "compaction:clearCompactionStatus": OF_A_RUN,
    "compaction:recoverCompaction": OF_A_RUN,
    "compaction:getThreadCompactionState": "Internal, and nothing calls it.",
  },
});
