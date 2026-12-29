// @ts-expect-error Bun provides this module to its runner, not the app's tsconfig.
import { describe, expect, test } from "bun:test";

import type { SwitchedReply } from "@/lib/messages";
import { switchedWords } from "./switched-note";

const chatgpt = { kind: "plan" as const, provider: "chatgpt" as const };
const grok = { kind: "plan" as const, provider: "grok" as const };
const openai = { kind: "key" as const, provider: "openai" as const };

describe("the note under a reply that moved", () => {
  test.each([
    [{ ranOut: [chatgpt], to: openai }, false, "Your ChatGPT plan ran out, so this used your OpenAI key."],
    [{ ranOut: [openai], to: chatgpt }, false, "Your OpenAI key ran out, so this used your ChatGPT plan."],
    [
      { ranOut: [chatgpt, grok], to: openai },
      false,
      "Your ChatGPT plan and your Grok plan ran out, so this used your OpenAI key.",
    ],
    [{ ranOut: [chatgpt], to: { kind: "credits" as const } }, false, "Your ChatGPT plan ran out, so this used your credits."],
    [{ ranOut: [chatgpt], to: grok }, true, "Your ChatGPT plan ran out, so this moved to your Grok plan."],
  ])("says what ran out and what answered", (switched: SwitchedReply, failed: boolean, words: string) => {
    expect(switchedWords(switched, failed)).toBe(words);
  });
});
