import { expect, test } from "bun:test";

import { checkedSchema } from "../convex/inference/checkedSchema";

const { validate } = checkedSchema({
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
});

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
