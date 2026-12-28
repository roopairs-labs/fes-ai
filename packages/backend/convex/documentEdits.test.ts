/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { expect, test } from "vitest";

import { api, internal } from "./_generated/api";
import { createDocumentBody } from "./artifactContent";
import schema from "./schema";

/* A person saves a document that FES AI has changed since they opened it. */

const modules = import.meta.glob("/convex/**/*.ts");
const ISSUER = "https://test.fes.ai";
const ANN = { subject: "ann", issuer: ISSUER, tokenIdentifier: `${ISSUER}|ann` };
const LIST = "* Milk: 6 gallons\n* Butter: 4 pounds";

async function openList(format: "markdown" | "code" = "markdown") {
  const t = convexTest(schema, modules);
  const now = Date.now();
  const { threadId, documentId } = await t.run(async (ctx) => {
    const threadId = await ctx.db.insert("threads", { userId: "ann", title: "Orders", createdAt: now, updatedAt: now });
    const documentId = await ctx.db.insert("documents", {
      threadId,
      userId: "ann",
      title: "Order list",
      format,
      contentId: await createDocumentBody(ctx, LIST),
      hasContent: true,
      status: "complete",
      /* Ahead of the clock, as after two changes in one millisecond. */
      updatedAt: now + 60_000,
    });
    return { threadId, documentId };
  });
  const ann = t.withIdentity(ANN);
  return {
    read: async () => (await ann.query(api.documents.getDocument, { documentId }))!,
    save: (edit: { content: string; base?: string; shownBase?: string }) =>
      ann.mutation(api.documents.updateDocumentContent, { documentId, ...edit }),
    fesAi: (find: string, replace: string, shown?: string) =>
      t.mutation(internal.documents.applyDocumentEdits, {
        documentId,
        userId: "ann",
        threadId,
        edits: [{ find, replace }],
        shown,
      }),
  };
}

test("a save made before FES AI's change keeps the change", async () => {
  const { fesAi, read, save } = await openList();
  await fesAi("6 gallons", "8 gallons");
  const answer = await save({
    content: "- Milk: 6 gallons\n- Butter: 4 pounds, salted",
    base: LIST,
    shownBase: "- Milk: 6 gallons\n- Butter: 4 pounds",
  });
  const text = "- Milk: 8 gallons\n- Butter: 4 pounds, salted";
  expect(answer).toMatchObject({ merged: text, bothKept: false });
  expect((await read()).content).toBe(text);
});

test("the same words changed by both are both kept", async () => {
  const { fesAi, read, save } = await openList("code");
  await fesAi("6 gallons", "8 gallons");
  const answer = await save({ content: LIST.replace("6 gallons", "7 crates"), base: LIST });
  expect(answer.bothKept).toBe(true);
  expect((await read()).content).toBe("* Milk: 8 gallons\n* Milk: 7 crates\n* Butter: 4 pounds");
});

test("a save to the newest copy is stored as it is", async () => {
  const { read, save } = await openList();
  expect(await save({ content: "Milk", base: LIST })).toMatchObject({ merged: null, bothKept: false });
  expect((await read()).content).toBe("Milk");
});

test("a page from before saves named their copy can still save", async () => {
  const { fesAi, read, save } = await openList();
  await fesAi("6 gallons", "8 gallons");
  expect(await save({ content: "Milk" })).toMatchObject({ merged: null });
  expect((await read()).content).toBe("Milk");
});

test("every change makes a later version", async () => {
  const { fesAi, read, save } = await openList();
  const versions = [(await read()).updatedAt];
  await fesAi("6 gallons", "8 gallons");
  versions.push((await read()).updatedAt);
  versions.push((await save({ content: "Milk", base: LIST })).version);
  expect((await read()).updatedAt).toBe(versions[2]);
  expect(versions[1]).toBeGreaterThan(versions[0]);
  expect(versions[2]).toBeGreaterThan(versions[1]);
});

test("a paragraph FES AI adds doesn't split a sentence the person carried on", async () => {
  const { fesAi, read, save } = await openList();
  await save({ content: `${LIST}, salted, from the f`, base: LIST });
  const added = await fesAi("4 pounds", "5 pounds\n* Bread: 9 loaves", LIST);
  expect((await read()).content).toBe("* Milk: 6 gallons\n* Butter: 5 pounds, salted, from the f\n* Bread: 9 loaves");

  /* Its next edit in the same reply is made to what it knows. */
  await fesAi("9 loaves", "9 loaves\n* Tea", added.shown);
  expect((await read()).content).toMatch(/salted, from the f\n\* Bread: 9 loaves\n\* Tea$/);
});

test("FES AI is told when the words it wants to change are gone", async () => {
  const { fesAi, save } = await openList();
  await save({ content: LIST.replace("6 gallons", "7 crates"), base: LIST });
  expect(await fesAi("6 gallons", "8 gallons")).toMatchObject({ ok: false, applied: 0, content: expect.stringContaining("7 crates") });
});

test("a change made to a number the person has carried on is refused, and FES AI gets the text of now", async () => {
  for (const [typed, edit] of [
    ["60 gallons", "Milk: 6"],
    ["6.5 gallons", "Milk: 6"],
    ["6,000 gallons", "Milk: 6"],
    ["6-8 gallons", "Milk: 6"],
    ["16 gallons", "6 gallons"],
    ["-6 gallons", "6 gallons"],
  ]) {
    for (const shown of [LIST, undefined]) {
      const { fesAi, read, save } = await openList();
      const content = LIST.replace("6 gallons", typed);
      await save({ content, base: LIST });
      const answer = await fesAi(edit, edit.replace("6", "8"), shown);
      expect(answer, typed).toMatchObject({ ok: false, applied: 0, content, shown: content });
      expect((await read()).content).toBe(content);
    }
  }
});

test("FES AI can make the change again to the text it got back", async () => {
  const { fesAi, read, save } = await openList();
  await save({ content: LIST.replace("6", "60"), base: LIST });
  const { shown } = await fesAi("Milk: 6", "Milk: 8", LIST);
  expect(await fesAi("Milk: 60", "Milk: 8", shown)).toMatchObject({ ok: true, applied: 1 });
  expect((await read()).content).toBe(LIST.replace("6", "8"));
});

test("a save from an older copy doesn't mix two numbers into a third", async () => {
  const { fesAi, read, save } = await openList();
  await fesAi("Milk: 6", "Milk: 8", LIST);
  expect(await save({ content: LIST.replace("6", "6.5"), base: LIST })).toMatchObject({ bothKept: true });
  expect((await read()).content).toBe("* Milk: 8 gallons\n* Milk: 6.5 gallons\n* Butter: 4 pounds");
});
