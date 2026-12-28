import { expect, test } from "bun:test";

import {
  createEditDocumentTool,
  extractStreamingField,
  sanitizeCodeFileName,
} from "../convex/inference/documents";
import { applyEditsSince, type FindReplaceEdit } from "../convex/inference/textMatch";

test("sanitizes code document filenames without changing valid extensions", () => {
  expect(sanitizeCodeFileName("../../src/index.ts", "typescript")).toBe(
    "index.ts",
  );
  expect(sanitizeCodeFileName('report:<draft>?.json', "json")).toBe(
    "report--draft--.json",
  );
});

test("falls back to an extension that matches the language", () => {
  expect(sanitizeCodeFileName("..", "python")).toBe("untitled.py");
  expect(sanitizeCodeFileName("", "unknown")).toBe("untitled.txt");
});

test("extracts code metadata while tool input is still streaming", () => {
  const partial =
    '{"title":"Example","fileName":"main.ts","language":"typescript","content":"const answer = 4';
  expect(extractStreamingField(partial, "fileName")).toBe("main.ts");
  expect(extractStreamingField(partial, "language")).toBe("typescript");
  expect(extractStreamingField(partial, "content")).toBe("const answer = 4");
});

test("two edits sent at once are made one after the other, each to the text the last one left", async () => {
  let current = "Milk: 6 gallons\nTea: 2 boxes";
  const applyEdits = async ({ edits, shown = "" }: { edits: FindReplaceEdit[]; shown?: string }) => {
    await Bun.sleep(edits[0].find.startsWith("Milk") ? 10 : 0);
    const result = applyEditsSince({ shown, current, isCode: false }, edits);
    current = result.content;
    return { ...result, title: "Order list" };
  };
  const { execute } = createEditDocumentTool({
    documents: [{ id: "list", content: current }],
    applyEdits,
    onResult: async () => {},
    onNoChange: async () => {},
  });
  const edit = (find: string, replace: string) =>
    execute!({ documentId: "list", edits: [{ find, replace }] }, { toolCallId: find, messages: [] } as never);

  expect(await Promise.all([edit("Milk: 6", "Milk: 60"), edit("Milk: 60", "Milk: 70"), edit("Milk: 7", "Milk: 8")])).toEqual([
    { applied: 1, ok: true },
    { applied: 1, ok: true },
    { applied: 0, ok: false, failed: [{ find: "Milk: 7", reason: expect.any(String) }], currentContent: current },
  ]);
  expect(current).toBe("Milk: 70 gallons\nTea: 2 boxes");
});
