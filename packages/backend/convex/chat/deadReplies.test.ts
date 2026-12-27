/// <reference types="vite/client" />
import streaming from "@convex-dev/persistent-text-streaming/test";
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import schema from "../schema";
import { INTERRUPTED_TURN_MESSAGE } from "../streamWatchdog";
import { appendUserTurn } from "../turns";

/* The watchdog ends replies whose job died (streamWatchdog.ts). It has to
   find them however many other replies are running, and it must leave those
   others alone. */

const modules = import.meta.glob("/convex/**/*.ts");
const SECOND = 1000;
const MINUTE = 60 * SECOND;
const STATUSES = ["thinking", "searching", "streaming"] as const;

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

function setup() {
  const t = convexTest(schema, modules);
  streaming.register(t);
  return t;
}
type T = ReturnType<typeof setup>;

const newChat = (t: T, userId: string) =>
  t.run((ctx) =>
    ctx.db.insert("threads", {
      userId,
      title: "Walk-in cooler",
      titleStatus: "ready",
      createdAt: Date.now(),
      updatedAt: Date.now(),
    }),
  );

/** Unfinished replies in one person's chat. Leave out `silentFor` for replies
 *  that never had a heartbeat. */
async function openReplies(
  t: T,
  {
    userId,
    count = 1,
    status = "streaming",
    sentAgo,
    silentFor,
  }: {
    userId: string;
    count?: number;
    status?: (typeof STATUSES)[number];
    sentAgo: number;
    silentFor?: number;
  },
) {
  const threadId = await newChat(t, userId);
  return await t.run(async (ctx) => {
    const now = Date.now();
    const ids: Id<"messages">[] = [];
    for (let i = 0; i < count; i += 1) {
      ids.push(
        await ctx.db.insert("messages", {
          threadId,
          userId,
          role: "assistant",
          content: "",
          status,
          phases: [],
          createdAt: now - sentAgo,
          updatedAt: now - sentAgo,
          ...(silentFor === undefined ? {} : { heartbeatAt: now - silentFor }),
        }),
      );
    }
    return ids;
  });
}

const sweep = (t: T) => t.mutation(internal.streamWatchdog.sweepStuckAssistantTurns, {});
/** The statuses these replies have now, each one once. */
const statuses = (t: T, ids: Id<"messages">[]) =>
  t.run(async (ctx) => {
    const rows = await Promise.all(ids.map((id) => ctx.db.get(id)));
    return [...new Set(rows.map((row) => row?.status))];
  });

describe("a reply whose job died is ended", () => {
  test.each(STATUSES)("replies that are still running don't hold it up (%s)", async (status) => {
    const t = setup();
    const open = await openReplies(t, {
      userId: "ann",
      count: 60,
      status,
      sentAgo: 20 * MINUTE,
      silentFor: 10 * SECOND,
    });
    const [dead] = await openReplies(t, { userId: "bob", status, sentAgo: 10 * MINUTE, silentFor: 10 * MINUTE });

    expect(await sweep(t)).toBe(1);

    expect(await t.run((ctx) => ctx.db.get(dead!))).toMatchObject({
      status: "error",
      content: INTERRUPTED_TURN_MESSAGE,
    });
    expect(await statuses(t, open)).toEqual([status]);
  });

  test("replies sent a moment ago don't hold it up either", async () => {
    const t = setup();
    const threadId = await newChat(t, "ann");
    const sent = await t.run(async (ctx) => {
      const ids: Id<"messages">[] = [];
      for (let i = 0; i < 60; i += 1) {
        const { assistantId } = await appendUserTurn(ctx, {
          threadId,
          userId: "ann",
          content: "why is the cooler warm",
          attachments: undefined,
          mentions: undefined,
          skillMentions: undefined,
          options: undefined,
          model: "Fast",
          userName: undefined,
          now: Date.now(),
        });
        ids.push(assistantId);
      }
      return ids;
    });
    const dead = await openReplies(t, { userId: "bob", sentAgo: 10 * MINUTE, silentFor: 10 * MINUTE });

    expect(await sweep(t)).toBe(1);

    expect(await statuses(t, dead)).toEqual(["error"]);
    expect(await statuses(t, sent)).toEqual(["streaming"]);
  });

  test("it is ended after three minutes of silence, and not before", async () => {
    const t = setup();
    const quiet = await openReplies(t, { userId: "ann", sentAgo: 10 * MINUTE, silentFor: 3 * MINUTE });
    const nearly = await openReplies(t, { userId: "bob", sentAgo: 10 * MINUTE, silentFor: 3 * MINUTE - 1 });

    expect(await sweep(t)).toBe(1);

    expect(await statuses(t, quiet)).toEqual(["error"]);
    expect(await statuses(t, nearly)).toEqual(["streaming"]);
  });

  test("a reply that never had a heartbeat goes by when it was sent", async () => {
    const t = setup();
    const old = await openReplies(t, { userId: "ann", sentAgo: 10 * MINUTE });
    const fresh = await openReplies(t, { userId: "bob", sentAgo: SECOND });

    expect(await sweep(t)).toBe(1);

    expect(await statuses(t, old)).toEqual(["error"]);
    expect(await statuses(t, fresh)).toEqual(["streaming"]);
  });

  test("when many die at once, the next sweep takes the rest", async () => {
    const t = setup();
    const dead = await openReplies(t, { userId: "ann", count: 60, sentAgo: 10 * MINUTE, silentFor: 10 * MINUTE });

    expect(await sweep(t)).toBe(50);
    expect(await sweep(t)).toBe(10);

    expect(await statuses(t, dead)).toEqual(["error"]);
  });
});
