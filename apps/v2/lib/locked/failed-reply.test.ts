// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { expect, test } from "bun:test";

import type { ChatMessage } from "../messages";
import { lockedWireMessages } from "./use-locked-thread";

/* A failed locked reply is saved with the error as its text. Those are our
   words, so the next turn must not send them to the model as its own. */

const after = (reply: Pick<ChatMessage, "status" | "content">): ChatMessage[] => [
  { id: "1", role: "user", content: "why is the walk-in warm", createdAt: 1 },
  { id: "2", role: "assistant", createdAt: 2, ...reply },
  { id: "3", role: "user", content: "and the ice machine", createdAt: 3 },
];
const sent = (messages: ChatMessage[]) => lockedWireMessages(messages).map((message) => message.content);

test("a failed reply is left out of the next turn", () => {
  const messages = after({ status: "error", content: "The model stopped responding. Try again." });
  expect(sent(messages)).toEqual(["why is the walk-in warm", "and the ice machine"]);
});

test("a reply that was cut off keeps its text", () => {
  const messages = after({ status: "stopped", content: "Check the condenser" });
  expect(sent(messages)).toEqual(["why is the walk-in warm", "Check the condenser", "and the ice machine"]);
});
