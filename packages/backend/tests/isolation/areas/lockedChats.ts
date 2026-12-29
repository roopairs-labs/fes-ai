import { api, internal } from "../../../convex/_generated/api";
import type { Doc, Id } from "../../../convex/_generated/dataModel";
import { sealAppRecordPatch } from "../../../convex/appRecords/lock";
import { defineArea } from "../lib/cases";
import { fillChat } from "../lib/chat";
import { NOW } from "../lib/world";

const SEALED = "wlk1.sealed-in-the-browser";
/** How often each company's locked chats have changed. */
const REVISION = { Acme: 7, Beta: 3 };

const lockOf = (text: string) => ({
  version: 1, salt: `${text} salt`, iterations: 1000, passwordWrapped: `${text} password`, recoveryWrapped: `${text} recovery key`,
});
const NEW_LOCK = lockOf("new");
const RECORD_SEALED = `wlk1.${"x".repeat(16)}.${"y".repeat(24)}`;
const RECORD_OPENING = "f".repeat(32);
/** What the tab opened with the password, sent along for the model to answer. */
const PROMPT = { role: "user", content: "Is the door seal worn?" };
const isAskedForAKey = (answer: unknown) => (answer as { status: number }).status === 402;

const bodiesOf = (messageIds: Id<"messages">[]) => messageIds.map((messageId) => ({ messageId, content: SEALED, updatedAt: NOW }));
const OF_A_TURN = "Internal. A turn passes its own reply, after turnPreflight let it start.";

/** Chats only a password opens. */
export const lockedChats = defineArea({
  files: ["lockedThreads", "lockedInference"],

  async seed(ctx, side) {
    const { company, tag, workspaceId, me } = side;
    const own = { userId: me.userId, createdAt: NOW, updatedAt: NOW };

    const unlocked = await ctx.db.insert("threads", { ...own, title: `Freezer door, ${me.name}`, workspaceId, shareId: `${tag}-door` });
    const { question, reply, followUp, running } = await fillChat(ctx, side, unlocked);
    // A chat can't be locked while a reply is being written.
    await ctx.db.patch(running, { status: "stopped" });

    const addLocked = () =>
      ctx.db.insert("threads", {
        ...own, title: "Locked chat", workspaceId, lock: lockOf(tag), lockedTitle: `${tag} title`, transcriptRevision: REVISION[company],
      });
    const say = (threadId: Id<"threads">, role: "user" | "assistant", fields: Partial<Doc<"messages">> = {}) =>
      ctx.db.insert("messages", { ...own, threadId, role, content: SEALED, sealed: true, ...fields });

    const locked = await addLocked();
    const prompt = await say(locked, "user");
    const answer = await say(locked, "assistant", { status: "complete", lockedAttemptId: `${tag}-first-attempt` });

    const busy = await addLocked();
    const unfinished = { content: "", sealed: undefined, status: "streaming" } as const;
    const attempt = `${tag}-second-attempt`;
    const writing = await say(busy, "assistant", { ...unfinished, lockedAttemptId: attempt });
    // Asked for by a tab from before attempts had ids.
    const oldTabs = await say(busy, "assistant", unfinished);

    const lockId = lockOf(tag).salt;
    const origin = `https://${tag}.jobs.example`;
    const recordServer = await ctx.db.insert("mcpServers", {
      ...own, name: `${tag} record app`, url: `${origin}/mcp`, enabled: true,
    });
    const record = {
      serverId: recordServer, endpoint: `${origin}/mcp`, kind: "job", id: "1042", label: `${tag} Job 1042`, url: `${origin}/jobs/1042`,
    };
    const recordThread = await ctx.db.insert("threads", {
      ...own, title: "New chat", workspaceId, appRecord: { kind: "record", value: record },
    });
    const lockedRecordThread = await addLocked();
    await ctx.db.patch(lockedRecordThread, await sealAppRecordPatch({ appRecord: { kind: "record", value: record } }, {
      sealed: RECORD_SEALED, opening: RECORD_OPENING,
    }));
    return {
      unlocked, everything: [question, reply, followUp, running], locked, lockId, prompt, answer, busy, writing,
      attempt, oldTabs, record, recordThread, lockedRecordThread,
    };
  },

  cases: (on) => [
    on.query(api.lockedThreads.lockFor, (side) => ({ threadId: side.locked }), {
      acmeGets: (answer) => (answer as { lockedTitle: string }).lockedTitle === "acme title",
    }),
    on.query(api.lockedThreads.transcriptRevisionFor, (side) => ({ threadId: side.locked }), {
      acmeGets: (answer) => answer === REVISION.Acme,
    }),
    on.mutation(api.lockedThreads.createLockedThread, () => ({ lock: NEW_LOCK })),
    on.mutation(
      api.lockedThreads.createLockedThread,
      () => ({ lock: NEW_LOCK, lockedTitle: SEALED }),
      { when: "from an old tab" },
    ),
    on.mutation(api.lockedThreads.lockThread, (side) => ({
      threadId: side.unlocked, lock: NEW_LOCK, lockedTitle: SEALED, bodies: bodiesOf(side.everything),
    })),
    on.mutation(api.lockedThreads.removeLock, (side) => ({
      threadId: side.locked, title: "Opened", bodies: bodiesOf([side.prompt, side.answer]),
    })),
    on.mutation(api.lockedThreads.lockThread, (side) => ({
      threadId: side.recordThread, lock: NEW_LOCK, lockedTitle: SEALED, bodies: [],
      sealedAppRecord: { sealed: RECORD_SEALED, opening: RECORD_OPENING },
    }), { when: "with a record attached" }),
    on.mutation(api.lockedThreads.removeLock, (side) => ({
      threadId: side.lockedRecordThread, title: "Opened", bodies: [],
      openedAppRecord: { sealed: RECORD_SEALED, opening: RECORD_OPENING, value: side.record },
    }), { when: "with a record attached" }),
    on.mutation(api.lockedThreads.setLockEnvelope, (side) => ({ threadId: side.locked, lock: NEW_LOCK, lockId: side.lockId })),
    on.mutation(
      api.lockedThreads.setLockEnvelope,
      (side) => ({ threadId: side.locked, lock: NEW_LOCK }),
      { when: "from an old tab" },
    ),
    on.mutation(api.lockedThreads.setLockedTitle, (side) => ({ threadId: side.locked, lockedTitle: SEALED, lockId: side.lockId })),
    on.mutation(
      api.lockedThreads.setLockedTitle,
      (side) => ({ threadId: side.locked, lockedTitle: SEALED }),
      { when: "from an old tab" },
    ),
    on.mutation(
      api.lockedThreads.sendLockedMessage,
      (side) => ({
        threadId: side.locked, content: SEALED, model: "Auto", thinking: true, lockedTitle: SEALED, attempts: true, lockId: side.lockId,
      }),
    ),
    on.mutation(
      api.lockedThreads.sendLockedMessage,
      (side) => ({ threadId: side.locked, content: SEALED, model: "Auto", thinking: false }),
      { when: "from an old tab" },
    ),
    on.mutation(api.lockedThreads.finishLockedTurn, (side) => ({
      threadId: side.busy, assistantId: side.writing, content: SEALED, status: "complete", outputTokens: 9, durationMs: 90, attemptId: side.attempt,
    })),
    on.mutation(
      api.lockedThreads.finishLockedTurn,
      (side) => ({ threadId: side.busy, assistantId: side.oldTabs, content: "", status: "error", errorMessage: "No answer came." }),
      { when: "failed, from an old tab" },
    ),
    on.mutation(api.lockedThreads.editLockedMessage, (side) => ({
      threadId: side.locked, messageId: side.prompt, content: SEALED, attempts: true, lockId: side.lockId,
      transcriptRevision: REVISION[side.company], promptUpdatedAt: NOW, replyId: side.answer, replyUpdatedAt: NOW,
    })),
    on.mutation(
      api.lockedThreads.editLockedMessage,
      (side) => ({ threadId: side.locked, messageId: side.prompt, content: SEALED }),
      { when: "from an old tab", acmeIsRefused: "This page is out of date" },
    ),
    on.mutation(api.lockedThreads.resetLockedTurn, (side) => ({
      threadId: side.locked, assistantId: side.answer, attempts: true, transcriptRevision: REVISION[side.company], lockId: side.lockId,
    })),
    on.mutation(
      api.lockedThreads.resetLockedTurn,
      (side) => ({ threadId: side.busy, assistantId: side.oldTabs }),
      { when: "from an old tab" },
    ),
    on.mutation(api.lockedThreads.beatLockedTurn, (side) => ({ threadId: side.busy, assistantId: side.writing })),
    on.query(
      internal.lockedThreads.turnPreflight,
      (side) => ({ userId: side.me.userId, threadId: side.busy, assistantId: side.writing }),
      { ownOnly: ["userId"], acmeGets: (answer) => (answer as { attemptId: string }).attemptId === "acme-second-attempt" },
    ),
    // Nobody here has a key for the model, which is what a turn asks for once the chat and the reply are theirs.
    on.route(
      "POST /locked-stream",
      (side) => ({ threadId: side.busy, assistantId: side.writing, attemptId: side.attempt, model: "Auto", messages: [PROMPT] }),
      { acmeGets: isAskedForAKey },
    ),
    on.route(
      "POST /locked-stream",
      (side) => ({ threadId: side.busy, assistantId: side.oldTabs, messages: [PROMPT] }),
      { when: "from an old tab", acmeGets: isAskedForAKey },
    ),
  ],

  exempt: {
    "lockedThreads:beat": OF_A_TURN,
    "lockedThreads:failTurn": OF_A_TURN,
    "lockedThreads:recordTurnCost": OF_A_TURN,
    "lockedThreads:turnState": OF_A_TURN,
    "lockedThreads:deleteReplyStreams": "Internal. Locking a chat passes the streams of its own replies.",
  },
});
