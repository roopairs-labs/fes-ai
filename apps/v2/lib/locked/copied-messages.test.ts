// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { expect, test } from "bun:test";
import { toModelMessages } from "@whirl/backend/convex/lockedInference";

import type { ChatMessage } from "../messages";
import { lockedWireMessages } from "./use-locked-thread";

/* A locked chat's tab sends the history itself. In a chat continued from one
   another person shared, the model has to know which messages are theirs, as
   it does in any other chat. */

const COPIED: ChatMessage[] = [
  { id: "1", role: "user", content: "Why is our walk-in cooler warm?", createdAt: 1, fromSharedChat: true },
  { id: "2", role: "assistant", content: "A dirty condenser coil is the usual cause.", createdAt: 2, fromSharedChat: true },
];
const own = (content: string): ChatMessage => ({ id: "3", role: "user", content, createdAt: 3 });
const PHOTO = "data:image/png;base64,AAAA";

/** What the model gets when the tab sends these. */
const sent = (messages: ChatMessage[], images?: string[]) =>
  toModelMessages(lockedWireMessages(messages, images)).map(({ role, content }) => ({
    role,
    parts: typeof content === "string" ? [{ type: "text", text: content }] : content,
  }));

test("the other person's messages go as one quote, ahead of the user's own", () => {
  const turns = sent([...COPIED, own("Which part do I clean first?")]);

  expect(turns).toHaveLength(1);
  const [quote, words] = turns[0]!.parts.map((part) => ("text" in part ? part.text : ""));
  expect(quote).toMatch(/^<shared_chat>[\s\S]*<\/shared_chat>$/);
  for (const { content } of COPIED) expect(quote).toContain(content);
  expect(words).toBe("Which part do I clean first?");
});

test("the user's photo stays with the user's own words", () => {
  const [turn] = sent([...COPIED, own("Is this the coil?")], [PHOTO]);

  expect(turn!.parts.slice(1)).toEqual([
    { type: "text", text: "Is this the coil?" },
    { type: "image", image: PHOTO },
  ]);
});

test("a copied reply asked for again answers the question above it", () => {
  // Asking again sends everything before that reply, so the question is last.
  expect(sent(COPIED.slice(0, 1))).toEqual([
    { role: "user", parts: [{ type: "text", text: "Why is our walk-in cooler warm?" }] },
  ]);
});

test("a chat with nothing copied is sent as it is", () => {
  const plain = COPIED.map((message) => ({ ...message, fromSharedChat: undefined }));

  expect(lockedWireMessages(plain).every((message) => !("fromSharedChat" in message))).toBe(true);
  expect(sent([...plain, own("Which part do I clean first?")])).toEqual([
    { role: "user", parts: [{ type: "text", text: "Why is our walk-in cooler warm?" }] },
    { role: "assistant", parts: [{ type: "text", text: "A dirty condenser coil is the usual cause." }] },
    { role: "user", parts: [{ type: "text", text: "Which part do I clean first?" }] },
  ]);
});
