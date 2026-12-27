import { generateText, tool, type JSONSchema7 } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { expect, test } from "bun:test";

import { checkedSchema } from "../convex/inference/checkedSchema";

const NOTE: JSONSchema7 = {
  type: "object",
  properties: {
    title: { type: "string" },
    label: { type: "string" },
    edits: {
      type: "array",
      items: { type: "object", properties: { find: { type: "string" } }, required: ["find"] },
    },
  },
  required: ["title"],
};
const { validate } = checkedSchema(NOTE);

async function heard(input: unknown) {
  const result = await validate!(input);
  return result.success ? "fine" : result.error.message;
}

test("a tool's input is fine, or the model hears which value is wrong and what it must be", async () => {
  expect(await heard({ title: "Quote", edits: [{ find: "a" }] })).toBe("fine");
  expect(await heard({ title: "Quote", label: null })).toBe("fine");
  expect(await heard({ label: "Quote" })).toBe("input.title must be a string");
  expect(await heard({ title: null })).toBe("input.title must be a string");
  expect(await heard({ title: "Quote", edits: "a" })).toBe("input.edits must be an array");
  expect(await heard({ title: "Quote", edits: [{ find: 3 }] })).toBe("input.edits[0].find must be a string");
  expect(await heard(["Quote"])).toBe("input must be an object");
});

test("the model hears only what is wrong, not its whole input again", async () => {
  const input = JSON.stringify({ title: ["Quote"], label: "a".repeat(5_000) });
  const model = new MockLanguageModelV4({
    doGenerate: {
      content: [{ type: "tool-call", toolCallId: "call_1", toolName: "createDocument", input }],
      finishReason: { unified: "tool-calls", raw: "tool_calls" },
      usage: {
        inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
        outputTokens: { total: 1, text: 1, reasoning: 0 },
      },
      warnings: [],
    },
  });
  const createDocument = tool({ inputSchema: checkedSchema(NOTE), execute: async () => "Saved" });

  const { content } = await generateText({ model, prompt: "Write a quote", tools: { createDocument } });

  const [refused] = content.filter((part) => part.type === "tool-error");
  expect(String(refused.error)).toEndWith("input.title must be a string");
  expect(String(refused.error).length).toBeLessThan(200);
});
