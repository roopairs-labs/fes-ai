// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { describe, expect, test } from "bun:test";
import { toModelMessages } from "@whirl/backend/convex/lockedInference";

import { lockedSendImages } from "../attachments";
import type { ChatMessage } from "../messages";
import {
  LOCKED_NO_MODEL_MESSAGE,
  LOCKED_PROMPT_GONE_MESSAGE,
  lockedRunProblem,
  lockedTurnRequestRejection,
  lockedWireMessages,
} from "./use-locked-thread";

/* A photo sent with no words is a prompt: it reaches the model on the
   user's own turn, first turn or later, never on the reply before it. */

const photo = "data:image/png;base64,AAAA";
const images = lockedSendImages([
  { id: "p", name: "part.png", type: "image/png", size: 3, dataUrl: photo, storageId: "" },
] as never);
const prior: ChatMessage[] = [
  { id: "1", role: "user", content: "identify a part", createdAt: 1 },
  { id: "2", role: "assistant", content: "please send a photo", createdAt: 2 },
];
const outgoing = (content: string): ChatMessage => ({ id: "new", role: "user", content, createdAt: 3 });

describe("a locked photo with no words", () => {
  for (const history of [[], prior]) {
    for (const text of ["", "part?"]) {
      test(`${history.length ? "after earlier turns" : "first turn"}, text ${JSON.stringify(text)}: the photo reaches the model on the user turn`, () => {
        const wire = lockedWireMessages([...history, outgoing(text)], images);
        expect(wire).toHaveLength(history.length + 1);
        expect(wire.at(-1)).toEqual({ role: "user", content: text, images: [photo] });
        // No other turn carries it.
        expect(wire.slice(0, -1).some((message) => "images" in message)).toBe(false);
        expect(lockedTurnRequestRejection({ threadId: "chat", model: "Fast", thinking: false, messages: wire })).toBeNull();
        const model = toModelMessages(wire);
        const last = model.at(-1)!;
        expect(last.role).toBe("user");
        expect(last.content).toEqual([...(text ? [{ type: "text", text }] : []), { type: "image", image: photo }]);
      });
    }
  }

  test("a blank reply in flight still drops out; a blank prompt without images too", () => {
    const wire = lockedWireMessages([...prior, outgoing("next"), { id: "r", role: "assistant", content: "", createdAt: 4 }]);
    expect(wire.map((message) => message.content)).toEqual(["identify a part", "please send a photo", "next"]);
    expect(lockedWireMessages([...prior, outgoing("")])).toHaveLength(2);
  });

  test("images never ride on another role: refused, not sent without the photo", () => {
    expect(() => lockedWireMessages(prior, images)).toThrow(/Send the photo again/);
    expect(() => lockedWireMessages([], images)).toThrow(/Send the photo again/);
  });
});

describe("lockedRunProblem: checked before anything is written", () => {
  const run = { threadId: "chat", model: "Fast", thinking: false };
  test("an ordinary prompt and a photo-only prompt pass", () => {
    expect(lockedRunProblem({ ...run, messages: [...prior, outgoing("next")] })).toBeNull();
    expect(lockedRunProblem({ ...run, messages: [...prior, outgoing("")], images })).toBeNull();
  });
  test("a retried photo-only prompt (its photo never stored) is refused, never rerun without it", () => {
    expect(lockedRunProblem({ ...run, messages: [...prior, outgoing("")] })).toBe(LOCKED_PROMPT_GONE_MESSAGE);
    expect(lockedRunProblem({ ...run, messages: [] })).toBe(LOCKED_PROMPT_GONE_MESSAGE);
  });
  test("no model recorded is refused, not guessed", () => {
    expect(lockedRunProblem({ ...run, model: "", messages: [outgoing("hi")] })).toBe(LOCKED_NO_MODEL_MESSAGE);
  });
  test("images over the cap are refused", () => {
    const big = `data:image/png;base64,${"A".repeat(12 * 1024 * 1024)}`;
    expect(lockedRunProblem({ ...run, messages: [outgoing("")], images: [big] })).toMatch(/8 MB/);
  });
});
