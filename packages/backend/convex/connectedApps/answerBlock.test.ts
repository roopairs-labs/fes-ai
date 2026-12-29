import { describe, expect, test } from "vitest";

import { parseAnswerBlock, readAnswerBlock } from "./answerBlock";

const BLOCK = { start: "<<record>>", end: "<<end>>" };
const RECORD = { id: "12", name: "Walk-in cooler <<end>>" };
const lines = (...all: string[]) => all.join("\n");
const block = lines(BLOCK.start, JSON.stringify(RECORD), BLOCK.end);

describe("the setting", () => {
  test("is two different lines", () => {
    expect(parseAnswerBlock({ ...BLOCK, note: "ignored" })).toEqual(BLOCK);
  });

  test("can name the tools that answer without one", () => {
    expect(parseAnswerBlock({ ...BLOCK, toolsWithout: ["whoami"] })).toEqual({ ...BLOCK, toolsWithout: ["whoami"] });
    for (const toolsWithout of ["whoami", [""], ["whoami", 7], {}, null]) {
      expect(parseAnswerBlock({ ...BLOCK, toolsWithout })).toEqual(BLOCK);
    }
  });

  test.each([undefined, null, "<<record>>", {}, { start: "a" }, { start: "a", end: "a" }, { start: "", end: "b" }, { start: "a\nb", end: "c" }, { start: " a", end: "b" }, { start: 1, end: 2 }, { start: "a".repeat(201), end: "b" }])(
    "%j is not one",
    (raw) => expect(parseAnswerBlock(raw)).toBeNull(),
  );
});

describe("reading an answer", () => {
  test("the record, and the lines around it", () => {
    expect(readAnswerBlock([lines('{"ok":true}', "Data from Acme Jobs.", block, "The end.")], BLOCK)).toEqual({
      ok: true,
      json: RECORD,
      before: lines('{"ok":true}', "Data from Acme Jobs."),
      after: "The end.",
    });
  });

  test("JSON over several lines, Windows line ends, and another part beside it", () => {
    const text = lines(BLOCK.start, JSON.stringify(RECORD, null, 2), BLOCK.end).replaceAll("\n", "\r\n");
    expect(readAnswerBlock(["A part of its own", text], BLOCK)).toMatchObject({ ok: true, json: RECORD });
  });

  test.each<[string, string, string]>([
    ["a code fence", "```json", "```"],
    ["a longer one", "`````", "`````"],
    ["one of tildes, with space around it", "\n~~~ json", "~~~  \n"],
  ])("the record in %s", (_name, opens, closes) => {
    for (const json of [JSON.stringify(RECORD), JSON.stringify(RECORD, null, 2)]) {
      const text = lines('{"ok":true}', BLOCK.start, opens, json, closes, BLOCK.end, "The end.");
      expect(readAnswerBlock([text], BLOCK)).toEqual({ ok: true, json: RECORD, before: '{"ok":true}', after: "The end." });
    }
  });

  test.each<[string, string[], string]>([
    ["no text", [], "missing"],
    ["no markers", ['{"id":"12"}'], "missing"],
    ["a marker inside a sentence", [`Look under ${BLOCK.start} for it`], "missing"],
    ["a marker in another case", [block.replace("<<record>>", "<<Record>>")], "missing"],
    ["only the end", [lines("{}", BLOCK.end)], "missing"],
    ["no end", [lines(BLOCK.start, "{}")], "not closed"],
    ["the end before the start", [lines(BLOCK.end, BLOCK.start, "{}")], "not closed"],
    ["the end in another part", [lines(BLOCK.start, "{}"), BLOCK.end], "not closed"],
    ["JSON that broke off", [lines(BLOCK.start, '{"id":"12"', BLOCK.end)], "not JSON"],
    ["a fence that isn't closed", [lines(BLOCK.start, "```json", "{}", BLOCK.end)], "not JSON"],
    ["a fence closed by a shorter one", [lines(BLOCK.start, "````", "{}", "```", BLOCK.end)], "not JSON"],
    ["a fence closed by a longer one", [lines(BLOCK.start, "```", "{}", "````", BLOCK.end)], "not JSON"],
    ["one of tildes closed by a shorter one", [lines(BLOCK.start, "~~~~", "{}", "~~~", BLOCK.end)], "not JSON"],
    ["a sentence in the fence", [lines(BLOCK.start, "```", "Here it is:", "{}", "```", BLOCK.end)], "not JSON"],
    ["an empty fence", [lines(BLOCK.start, "```", "```", BLOCK.end)], "not JSON"],
    ["nothing in it", [lines(BLOCK.start, BLOCK.end)], "not JSON"],
    ["two blocks", [lines(block, block)], "more than one"],
    ["two blocks in two parts", [block, block], "more than one"],
    ["a second end", [lines(block, BLOCK.end)], "more than one"],
  ])("%s", (_name, texts, why) => {
    expect(readAnswerBlock(texts, BLOCK)).toEqual({ ok: false, why });
  });
});
