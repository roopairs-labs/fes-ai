import { expect, test } from "vitest";

import { estimateTokens, roomForChat } from "../inference/chatHistory";

/* A chat is cut by an estimate of its tokens. Where that is far too low, the
   request is still more than the model takes, and the chat stays stuck. */

const rows = (make: (i: number) => string) => Array.from({ length: 500 }, (_, i) => make(i)).join("\n");

/** Bytes that look like a compressed picture's, the same ones every time. */
function pictureBytes(length: number) {
  let last = 1;
  return Array.from({ length }, () => String.fromCharCode((last = (last * 48_271) % 2_147_483_647) & 255)).join("");
}

// The numbers are what OpenAI's tokenizer (o200k_base) and Kimi K2.6's count.
test.each<[string, string, { openai: number; kimi: number }]>([
  ["ordinary text", "The cooler reads 50 degrees and the compressor won't start. ".repeat(100), { openai: 1_201, kimi: 1_201 }],
  ["a Dutch manual", "Reinig de condensor minstens eenmaal per drie maanden met een zachte borstel of een stofzuiger. Bewaar deze gebruiksaanwijzing in de buurt van het apparaat. ".repeat(50), { openai: 1_801, kimi: 2_501 }],
  ["an Excel sheet with empty cells", rows((i) => `| ${1000 + i} |  |  | ${i % 40} |  |  |  |`), { openai: 9_000, kimi: 9_000 }],
  ["numbers between tabs", rows((i) => [i, i * 7, i * 13].map((n) => n % 1000).join("\t")), { openai: 2_999, kimi: 2_999 }],
  ["one number on each line", rows((i) => String((i * 7) % 1000)), { openai: 999, kimi: 999 }],
  ["one word on each line", rows((i) => ["fuse", "relay", "gasket"][i % 3]!), { openai: 1_332, kimi: 1_165 }],
  ["a report lined up with spaces", rows((i) => [i, i * 7, i * 13].map((n) => String(n % 1000).padStart(10)).join("")), { openai: 4_999, kimi: 4_999 }],
  ["a picture written as text", btoa(pictureBytes(9_000)), { openai: 8_167, kimi: 8_037 }],
  ["emojis", "🔧🧊🌡️ ".repeat(200), { openai: 1_601, kimi: 1_801 }],
])("%s is counted about right", (_kind, text, { openai, kimi }) => {
  const estimate = estimateTokens(text);

  expect(estimate).toBeGreaterThan(Math.max(openai, kimi) * 0.7);
  expect(estimate).toBeLessThan(Math.min(openai, kimi) * 1.5);
});

test("the free model's chat leaves room in the 272,000 tokens it reads", () => {
  expect(roomForChat("Fast", { custom: null, override: null })).toBeLessThan(272_000 * 0.75);
});
