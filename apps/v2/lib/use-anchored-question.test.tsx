// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { expect, test } from "bun:test";

import { mountInTest } from "@/components/team/mount-in-test";
import type { ChatMessage } from "./messages";
import { useAnchoredQuestion } from "./use-anchored-question";

/** Turns of one question and its reply. The one named is being answered. */
const chat = (turns: number, answering?: number) =>
  Array.from({ length: turns }, (_, i) => i + 1).flatMap((n) => [
    { id: `question ${n}`, role: "user" },
    { id: `reply ${n}`, role: "assistant", status: n === answering ? "streaming" : "complete" },
  ]) as ChatMessage[];

function Anchored({ messages }: { messages?: ChatMessage[] }) {
  return <p>{useAnchoredQuestion(messages) ?? "none"}</p>;
}

test("it's the question being answered, until there is a new one", async () => {
  const page = await mountInTest(<Anchored />);
  const anchoredIn = async (messages: ChatMessage[]) => {
    await page.render(<Anchored messages={messages} />);
    return page.text();
  };

  expect(page.text()).toBe("none");
  expect(await anchoredIn(chat(4))).toBe("question 4");
  expect(await anchoredIn(chat(4, 1))).toBe("question 1");
  expect(await anchoredIn(chat(4))).toBe("question 1");
  expect(await anchoredIn(chat(4, 4))).toBe("question 4");
  expect(await anchoredIn(chat(4, 2))).toBe("question 2");
  expect(await anchoredIn(chat(5))).toBe("question 5");
});
