// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { describe, expect, test } from "bun:test";

import type { ChatMessage } from "@/lib/messages";

import {
  type LockedSnapshot,
  keepIfUnchanged,
  openTranscriptSnapshot,
  reuseOpenedRow,
  snapshotLockedEdit,
} from "./transcript-revision";

const row = (id: string, role: ChatMessage["role"], content: string, updatedAt?: number): ChatMessage =>
  ({ id, role, content, createdAt: 1, ...(updatedAt !== undefined ? { updatedAt } : {}) }) as ChatMessage;

const deferred = () => {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  return { promise, resolve };
};

describe("rows and revision always come from the same snapshot object", () => {
  test("one frozen object carries the opened rows and the revision delivered with them", async () => {
    const snapshot = await openTranscriptSnapshot({
      rows: [row("u1", "user", "sealed-hi"), row("a1", "assistant", "sealed-yo")],
      revision: 5,
      isCurrent: () => true,
      openRow: async (r) => ({ ...r, content: r.content.replace("sealed-", "") }),
    });
    expect(snapshot).not.toBeNull();
    expect(Object.isFrozen(snapshot)).toBe(true);
    expect(snapshot!.messages.map((r) => r.content)).toEqual(["hi", "yo"]);
    expect(snapshot!.revision).toBe(5);
  });

  test("while a newer delivery decrypts, the rendered snapshot keeps its own rows and revision", async () => {
    // What is on screen: revision 4 with its rows.
    let rendered: LockedSnapshot = Object.freeze({
      messages: [row("u1", "user", "old")],
      revision: 4,
    });
    const gate = deferred();
    const opening = openTranscriptSnapshot({
      rows: [row("u1", "user", "sealed-new"), row("a1", "assistant", "sealed-reply")],
      revision: 5,
      isCurrent: () => true,
      openRow: async (r) => {
        await gate.promise;
        return { ...r, content: r.content.replace("sealed-", "") };
      },
    });
    // A retry or edit taken now names revision 4 with the history it showed.
    expect(rendered.revision).toBe(4);
    expect(rendered.messages.map((r) => r.content)).toEqual(["old"]);
    gate.resolve();
    const next = await opening;
    rendered = next!; // one setState swaps both at once
    expect(rendered.revision).toBe(5);
    expect(rendered.messages.map((r) => r.content)).toEqual(["new", "reply"]);
  });

  test("a delivery superseded before it finished opening produces nothing", async () => {
    let current = true;
    const opening = openTranscriptSnapshot({
      rows: [row("u1", "user", "x")],
      revision: 6,
      isCurrent: () => current,
      openRow: async (r) => r,
    });
    current = false;
    expect(await opening).toBeNull();
  });

  test("a revision still loading is undefined, never a guessed number", async () => {
    const snapshot = await openTranscriptSnapshot({
      rows: [],
      revision: undefined,
      isCurrent: () => true,
      openRow: async (r) => r,
    });
    expect(snapshot!.revision).toBeUndefined();
  });
});

describe("snapshotLockedEdit reads everything from the snapshot it is given", () => {
  test("revision, prompt and reply stamps come from that one snapshot", () => {
    const snapshot: LockedSnapshot = Object.freeze({
      messages: [
        row("u1", "user", "hi", 10),
        row("a1", "assistant", "yo", 11),
        row("u2", "user", "next", 12),
      ],
      revision: 7,
    });
    expect(snapshotLockedEdit(snapshot, "u1")).toEqual({
      transcriptRevision: 7,
      promptUpdatedAt: 10,
      replyId: "a1",
      replyUpdatedAt: 11,
    });
    expect(snapshotLockedEdit(snapshot, "u2")).toEqual({
      transcriptRevision: 7,
      promptUpdatedAt: 12,
      replyId: null,
    });
  });
});

describe("an opened row is reused only when nothing about it changed", () => {
  test("stopped before the first word: same empty body, but the new status and updatedAt show", async () => {
    const prompt = row("p", "user", "prompt", 10);
    const pending: ChatMessage = { ...row("a", "assistant", "", 11), status: "streaming" };
    const stopped: ChatMessage = { ...pending, status: "stopped", updatedAt: 20 };
    const byId = new Map([prompt, pending].map((r) => [r.id, r]));
    const next = await openTranscriptSnapshot({
      rows: [prompt, stopped],
      revision: 3,
      isCurrent: () => true,
      openRow: async (r) => reuseOpenedRow(byId.get(r.id), r, r.content),
    });
    expect(next!.messages[0]).toBe(prompt); // unchanged: same object
    expect(next!.messages[1].status).toBe("stopped");
    expect(next!.messages[1].updatedAt).toBe(20);
    // The edit names the reply version the server has, so it goes ahead.
    expect(snapshotLockedEdit(next!, "p")).toMatchObject({
      transcriptRevision: 3,
      replyId: "a",
      replyUpdatedAt: 20,
    });
  });

  test("same opened content and same fields: the previous object is handed back", () => {
    const before = row("u", "user", "hi", 5);
    expect(reuseOpenedRow(before, { ...before, content: "sealed" }, "hi")).toBe(before);
  });
});

describe("unchanged rows keep their identity across a new page array", () => {
  test("fresh nested objects with the same values still reuse the opened row", () => {
    const before = {
      ...row("a", "assistant", "opened", 5),
      status: "complete",
      attachments: [{ name: "plan.png" }],
    } as unknown as ChatMessage;
    // The subscription re-delivered the page: new objects, same values.
    const delivered = {
      ...row("a", "assistant", "sealed", 5),
      status: "complete",
      attachments: [{ name: "plan.png" }],
    } as unknown as ChatMessage;
    expect(reuseOpenedRow(before, delivered, "opened")).toBe(before);
  });

  test("a page update that changed nothing keeps the very same snapshot", () => {
    const a = row("u", "user", "hi", 1);
    const b = row("a", "assistant", "yo", 2);
    const previous: LockedSnapshot = Object.freeze({ messages: [a, b], revision: 4 });
    const same: LockedSnapshot = Object.freeze({ messages: [a, b], revision: 4 });
    expect(keepIfUnchanged(previous, same)).toBe(previous);
  });

  test("one row changed, or the revision moved: the new snapshot, other rows still shared", () => {
    const a = row("u", "user", "hi", 1);
    const b = row("a", "assistant", "yo", 2);
    const previous: LockedSnapshot = Object.freeze({ messages: [a, b], revision: 4 });
    const changed: LockedSnapshot = Object.freeze({
      messages: [a, row("a", "assistant", "yo!", 3)],
      revision: 5,
    });
    const next = keepIfUnchanged(previous, changed);
    expect(next).toBe(changed);
    expect(next.messages[0]).toBe(a);
    expect(keepIfUnchanged(previous, Object.freeze({ messages: [a, b], revision: 5 }))).not.toBe(previous);
  });
});
