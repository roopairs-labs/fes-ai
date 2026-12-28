import { describe, expect, test } from "bun:test";

import { buildSystemPrompt } from "../convex/prompts";

/* The prompt has room for 48,000 characters of documents and 60,000 of pages.
   What didn't fit used to be dropped without a word, so the list read as
   complete and a missing document looked deleted. */

type Documents = NonNullable<Parameters<typeof buildSystemPrompt>[0]["threadDocuments"]>;
type Pages = NonNullable<Parameters<typeof buildSystemPrompt>[0]["threadHtmlArtifacts"]>;

const promptWith = (threadDocuments: Documents, threadHtmlArtifacts: Pages = []) =>
  buildSystemPrompt({ search: false, now: 0, threadDocuments, htmlEnabled: true, threadHtmlArtifacts });

const document = (id: string, size: number, rest: Partial<Documents[number]> & { link?: string } = {}) => ({
  id,
  title: `Plan ${id}`,
  content: id.repeat(size),
  ...rest,
});
const page = (id: string, size: number, rest: Partial<Pages[number]> & { link?: string } = {}) => ({
  id,
  title: `Page ${id}`,
  mode: "full",
  runtime: "html" as const,
  content: id.repeat(size),
  ...rest,
});

const HEADING = "### Also in this chat, but not shown here because there was no room\n\n";

/** What the prompt says about the ones it left out: a sentence, then a line for each. */
function leftOut(prompt: string) {
  const note = prompt.split(HEADING)[1]?.split("\n\n")[0] ?? "";
  const [sentence, ...lines] = note.split("\n");
  return { sentence, lines };
}

describe("documents", () => {
  test("each one there was no room for is named, with its id and link", () => {
    const prompt = promptWith([
      document("a", 30_000),
      document("b", 30_000),
      document("c", 10, { link: "https://ai.example.com/doc/c1" }),
      document("d", 10),
    ]);

    expect(leftOut(prompt).lines).toEqual([
      '- "Plan c" (id: c, public link: https://ai.example.com/doc/c1)',
      '- "Plan d" (id: d)',
    ]);
    expect(prompt).toContain(`### "Plan a" (id: a)\n\n${"a".repeat(30_000)}\n\n`);
    expect(prompt).toContain(`### "Plan b" (id: b)\n\n${"b".repeat(18_000)}\n…(truncated)…\n\n${HEADING}`);
    expect(prompt).not.toContain("c".repeat(10));
  });

  test("a file is named the way people ask for it", () => {
    const prompt = promptWith([
      document("a", 48_000),
      document("b", 10, { format: "code", fileName: "parts.csv", language: "csv" }),
    ]);

    expect(leftOut(prompt).lines).toEqual(['- "Plan b" (id: b, code file: parts.csv, language: csv)']);
  });

  test("the model is told they still exist, and how to get the text", () => {
    const { sentence } = leftOut(promptWith([document("a", 48_000), document("b", 10)]));

    expect(sentence).toMatch(/still exist/);
    expect(sentence).toMatch(/call `editDocument` with its id/);
    expect(sentence).toMatch(/an edit whose `find` text isn't there changes nothing and returns the current text/);
  });

  test("one that is cut off says so, and how to get the rest", () => {
    const prompt = promptWith([document("a", 30_000), document("b", 30_000)]);

    expect(prompt).toContain(
      "\n…(truncated)…\n\nOnly the start of \"Plan b\" (id: b) is shown here. To read or change the rest, call `editDocument` with its id: an edit whose `find` text isn't there changes nothing and returns the current text.",
    );
    expect(prompt).not.toContain('Only the start of "Plan a"');
    expect(prompt).not.toContain(HEADING);
  });

  test("when everything fits, nothing is added", () => {
    const prompt = promptWith([document("a", 30_000), document("b", 18_000)], [page("c", 60_000)]);

    expect(prompt).not.toContain(HEADING);
    expect(prompt).not.toContain("Only the start of");
  });
});

describe("pages", () => {
  test("each one there was no room for is named, with its kind, id and link", () => {
    const prompt = promptWith(
      [],
      [
        page("a", 60_000),
        page("b", 10, { link: "https://ai.example.com/visual/b1" }),
        page("c", 10, { mode: "inline", runtime: "react" }),
      ],
    );

    expect(leftOut(prompt).lines).toEqual([
      '- "Page b" (HTML full, id: b, public link: https://ai.example.com/visual/b1)',
      '- "Page c" (React inline, id: c)',
    ]);
    expect(leftOut(prompt).sentence).toMatch(/call `editHtml` with its id/);
    expect(prompt).toContain(`### "Page a" (HTML full, id: a)\n\n\`\`\`html\n${"a".repeat(60_000)}\n\`\`\`\n\n${HEADING}`);
  });

  test("one that is cut off says so, after its code", () => {
    const prompt = promptWith([], [page("a", 70_000)]);

    expect(prompt).toContain(
      "\n…(truncated)…\n```\n\nOnly the start of \"Page a\" (HTML full, id: a) is shown here. To read or change the rest, call `editHtml` with its id:",
    );
  });

  test("one with live data still says it can't be shared", () => {
    const prompt = promptWith([], [page("a", 60_000), page("b", 10, { runtime: "react", bindings: ["orders", "vendors"] })]);

    expect(leftOut(prompt).lines).toEqual([
      '- "Page b" (React full, id: b). Its live data bindings: orders, vendors. It is not publicly shareable.',
    ]);
  });
});
