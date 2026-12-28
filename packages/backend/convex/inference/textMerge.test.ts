import { describe, expect, test } from "vitest";

import { numbersNobodyWrote, randomFrom, randomNumbers, retyped } from "./randomNumbers.fixtures";
import { changesBetween, cutsWord, mergeText, wordsOf } from "./textMerge";

const LIST = "Eggs: 10 dozen.\n\nMilk: 6 gallons.\n\nButter: 4 pounds.";
const merge = (mine: string, theirs: string, base = LIST, isCode = false) =>
  mergeText({ base, mine, theirs }, { isCode });
const both = (text: string) => ({ text, bothKept: false });

describe("two changes to one document", () => {
  test("in different paragraphs, both land", () => {
    expect(merge(LIST + " Salted only.", LIST.replace("6 g", "8 g"))).toEqual(
      both(LIST.replace("6 g", "8 g") + " Salted only."),
    );
  });

  test("in the same sentence, both land", () => {
    expect(merge("Milk: 6 gallons, whole.", "Milk: 8 gallons.", "Milk: 6 gallons.")).toEqual(
      both("Milk: 8 gallons, whole."),
    );
  });

  test("words typed at the end stay in their paragraph when a new one is added below", () => {
    const typed = LIST + " Salted only";
    expect(merge(typed, LIST + "\n\nBread: 5 loaves.")).toEqual(both(typed + "\n\nBread: 5 loaves."));
    expect(merge(typed, LIST.replace("4 pounds.", "4 kilos\n\nBread: 5"))).toMatchObject({
      text: LIST.replace("4 pounds.", "4 kilos Salted only\n\nBread: 5"),
    });
    expect(merge(typed, LIST.replace("4 pounds.", "5 pounds.\n\nBread: 5 loaves."))).toMatchObject({
      text: LIST.replace("4 pounds.", "5 pounds. Salted only\n\nBread: 5 loaves."),
    });
    expect(merge(typed, LIST.replace("4 pounds.", "4 kilos.\n\nBread: 5 loaves."))).toMatchObject({
      text: LIST.replace("4 pounds.", "4 kilos. Salted only\n\nBread: 5 loaves."),
    });
    expect(merge(typed, LIST + " Fresh.\n\nBread: 5 loaves.")).toEqual(
      both(LIST + " Fresh. Salted only\n\nBread: 5 loaves."),
    );
  });

  test("a paragraph added above stays above what was typed", () => {
    expect(merge("Dear team, " + LIST, "Order list\n\n" + LIST)).toEqual(both("Order list\n\nDear team, " + LIST));
  });

  test("two additions at the same place are both there", () => {
    expect(merge(LIST + " Salted.", LIST + " By 6 am.")).toEqual(both(LIST + " By 6 am. Salted."));
    expect(merge(LIST + "\n\nTea", LIST + "\n\nBread")).toEqual(both(LIST + "\n\nBread\n\nTea"));
  });

  test("the same change on both sides is made once", () => {
    const changed = LIST.replace("6", "8") + "\n\nBread";
    expect(merge(changed, changed)).toEqual(both(changed));
    expect(merge(changed + " and tea", LIST.replace("6", "8"))).toEqual(both(changed + " and tea"));
  });

  test("a sentence both took out is gone", () => {
    const base = "One. Two. Three. Four.";
    expect(merge("One. Four.", "One. Two. Four.", base)).toEqual(both("One. Four."));
    expect(merge("One. Four.", "One. Two.", base)).toEqual(both("One. "));
  });
});

describe("the same words changed on both sides", () => {
  const mine = LIST.replace("6 gallons", "7 crates");
  const theirs = LIST.replace("6 gallons", "8 gallons");

  test("keeps both lines, FES AI's first", () => {
    expect(merge(mine, theirs)).toEqual({
      text: "Eggs: 10 dozen.\n\nMilk: 8 gallons.\n\nMilk: 7 crates.\n\nButter: 4 pounds.",
      bothKept: true,
    });
  });

  test("keeps what was typed in a paragraph the other side took out", () => {
    const typed = LIST.replace("6 gallons", "6 big gallons");
    expect(merge(typed, LIST.replace("Milk: 6 gallons.\n\n", ""))).toMatchObject({
      text: expect.stringContaining("6 big gallons"),
      bothKept: true,
    });
    expect(merge(LIST.replace("Milk: 6 gallons.\n\n", ""), theirs)).toMatchObject({
      text: expect.stringContaining("Milk: 8 gallons."),
      bothKept: true,
    });
  });

  test("keeps a list one list and a table one table", () => {
    expect(merge("- Eggs\n- Tea\n- Rice", "- Eggs\n- Oil\n- Rice", "- Eggs\n- Milk\n- Rice").text).toBe(
      "- Eggs\n- Oil\n- Tea\n- Rice",
    );
    const table = (temp: string) => `| Unit | Temp |\n| --- | --- |\n| Cooler | ${temp} |`;
    expect(merge(table("41"), table("39"), table("38")).text).toBe(table("39") + "\n| Cooler | 41 |");
  });

  test("keeps a line that ends in a line break in its paragraph, without a stray backslash", () => {
    const lines = (milk: string) => `Eggs: 10.\\\nMilk: ${milk}\\\nButter: 4.`;
    expect(merge(lines("7 crates."), lines("8 gallons."), lines("6 gallons."))).toEqual({
      text: "Eggs: 10.\\\nMilk: 8 gallons.\\\nMilk: 7 crates.\\\nButter: 4.",
      bothKept: true,
    });
  });

  test("repeats only the line that differs", () => {
    const base = "Milk: 6\nTea: 2";
    expect(merge("Milk: 7\nTea: 3", "Milk: 8\nTea: 2 boxes", base, true)).toEqual({
      text: "Milk: 8\nMilk: 7\nTea: 3 boxes",
      bothKept: true,
    });
  });

  test("puts no empty lines in a code file", () => {
    expect(merge("milk: 7\n", "milk: 8\n", "milk: 6\n", true).text).toBe("milk: 8\nmilk: 7\n");
  });

  test("can also keep only the other side", () => {
    expect(mergeText({ base: LIST, mine, theirs }, { keep: "theirs" })).toEqual(both(theirs));
  });
});

describe("one word or number changed on both sides", () => {
  test.each([
    ["6 gallons", "60 gallons", "8 gallons"],
    ["6 gallons", "6.5 gallons", "8 gallons"],
    ["4 F", "-4 F", "5 F"],
    ["1,200 lb", "1,300 lb", "2,200 lb"],
    ["1 1/2 in", "2 1/2 in", "1 3/4 in"],
    ["10:30 am", "10:45 am", "11:30 am"],
    ["2026-12-28", "2026-12-29", "2027-12-28"],
    ["WR55X-10943", "WR55X-10944", "WR60X-10943"],
    ["16×25", "20×25", "16×26"],
    ["16 x 25 x 1", "20 x 25 x 1", "16 x 25 x 2"],
    ['24" x 36"', '30" x 36"', '24" x 40"'],
    ["1 200 lb", "1 300 lb", "2 200 lb"],
    ["555 123-4567", "555 123-4568", "556 123-4567"],
    ["(555) 123-4567", "(556) 123-4567", "(555) 123-4568"],
    ["save 10%", "save 15%", "save 20"],
    ["well-known", "ill-known", "well-done"],
    ["note\\_2", "note\\_3", "memo\\_2"],
    ["ann@shop.test", "ann@store.test", "bob@shop.test"],
    ["https://a.test/x?id=1", "https://a.test/y?id=1", "https://a.test/x?id=2"],
    ["6 . 5", "6. 5", "6 .5"],
  ])("%s: %s and %s are both kept", (base, mine, theirs) => {
    const line = (value: string) => `Unit: ${value} here`;
    expect(merge(line(mine), line(theirs), line(base))).toEqual({
      text: `${line(theirs)}\n\n${line(mine)}`,
      bothKept: true,
    });
  });

  test("two numbers in one line are still two", () => {
    expect(merge("Filter 30 x 36, $8.50.", "Filter 24 x 36, $9.50.", "Filter 24 x 36, $8.50.")).toEqual(
      both("Filter 30 x 36, $9.50."),
    );
    expect(merge("| 7 | 8 |", "| 6 | 9 |", "| 6 | 8 |")).toEqual(both("| 7 | 9 |"));
    expect(merge("**6** gallons", "8 gallons", "6 gallons")).toEqual(both("**8** gallons"));
  });

  test("a place inside a word or number is told from one beside it", () => {
    const cut = (marked: string) => cutsWord(marked.replace("^", ""), marked.indexOf("^"));
    for (const inside of ["6^0", "6^.5", "6.^5", "-^4 F", "1,^200", "1^ 1/2", "10^:30", "gallon^s", "WR55X^-10943", "don^'t", "10^%", "16^×25", "16 x^ 25", "1^ 200", "(555)^ 123-4567"]) {
      expect(cut(inside), inside).toBe(true);
    }
    for (const beside of ["6^ gallons", "6^.", "6^, 5", "Milk:^ 6", "- ^4", "margin:^12px", "foo^.bar", "f(^6)", "|^6|", "6^ x", "6 ^gallons x 2", "3^ 25", "**6^** x", "(6)^ 25", "+1 ^(555) 123-4567", "^6", "6^", "**^6"]) {
      expect(cut(beside), beside).toBe(false);
    }
  });
});

function randomText(random: (below: number) => number) {
  const words = ["oil", "tea", "rice", "|", "-", "\n", "\n\n", "5", ".", "**"];
  return Array.from({ length: random(40) }, () => words[random(words.length)]).join(" ");
}

/** Takes words out, and puts in ones that are in no other text. */
function randomEdit(random: (below: number) => number, text: string, tag: string) {
  const words = wordsOf(text);
  const added: string[] = [];
  for (let edit = 0; edit <= random(4); edit += 1) {
    const word = `${tag}${edit}`;
    added.push(word);
    words.splice(random(words.length + 1), random(3), " ", word, " ");
  }
  return { text: words.join(""), added };
}

test("no word either side adds is ever lost", () => {
  for (let seed = 1; seed <= 20_000; seed += 1) {
    const random = randomFrom(seed);
    const base = randomText(random);
    const mine = randomEdit(random, base, "mine");
    const theirs = randomEdit(random, base, "theirs");
    const { text } = mergeText({ base, mine: mine.text, theirs: theirs.text }, { isCode: random(2) === 0 });
    const words = new Set(wordsOf(text));
    /* An edit can take out a word its own side just added. */
    const expected = [...mine.added, ...theirs.added].filter((word) => (mine.text + theirs.text).includes(word));
    expect(expected.filter((word) => !words.has(word)), `seed ${seed}`).toEqual([]);
  }
});

/** A line break in a document is a backslash at the end of the line. With
 *  nothing below it to go on with, it shows as a backslash. */
const strayBackslash = /\\\s*?(\n\s*?\n|\n?$)/;

test("no line break is left without a line below it", () => {
  let kept = 0;
  for (let seed = 1; seed <= 10_000; seed += 1) {
    const random = randomFrom(seed);
    const paragraphs = Array.from({ length: 1 + random(3) }, () =>
      Array.from({ length: 1 + random(3) }, () => `Item ${"abcdef"[random(6)]}: ${random(9)} boxes.`),
    );
    const changed = (tag: string) => {
      const next = paragraphs.map((lines) => [...lines]);
      for (let edit = 0; edit <= random(3); edit += 1) {
        const lines = next[random(next.length)];
        const at = random(lines.length + 1);
        const put = [[], [`${tag}${edit} new.`], [`Item ${tag}: ${random(9)} boxes.`]][random(3)];
        lines.splice(at, random(2), ...put);
      }
      return written(next);
    };
    const [base, mine, theirs] = [written(paragraphs), changed("mine"), changed("theirs")];
    const { text, bothKept } = mergeText({ base, mine, theirs });
    expect(text, `seed ${seed}`).not.toMatch(strayBackslash);
    if (bothKept) kept += 1;
  }
  expect(kept).toBeGreaterThan(500);
});

const written = (paragraphs: string[][]) =>
  paragraphs
    .filter((lines) => lines.length > 0)
    .map((lines) => lines.join("\\\n"))
    .join("\n\n");

test("no number is stored that neither side wrote", () => {
  let merged = 0;
  for (let seed = 1; seed <= 20_000; seed += 1) {
    const random = randomFrom(seed);
    const base = randomNumbers(random);
    const mine = retyped(random, base);
    const theirs = retyped(random, base);
    const { text, bothKept } = mergeText({ base, mine, theirs }, { isCode: random(2) === 0 });
    expect(numbersNobodyWrote(text, mine, theirs), `seed ${seed}`).toEqual([]);
    if (!bothKept && text !== mine && text !== theirs) merged += 1;
  }
  /* Most of them do change both sides without a clash. */
  expect(merged).toBeGreaterThan(5_000);
});

test("the changes between two texts turn one into the other", () => {
  for (let seed = 1; seed <= 5_000; seed += 1) {
    const random = randomFrom(seed);
    const before = wordsOf(randomText(random));
    const after = wordsOf(random(2) ? randomText(random) : randomEdit(random, before.join(""), "new").text);
    const result = [...before];
    for (const { from, to, put } of changesBetween(before, after).reverse()) result.splice(from, to - from, ...put);
    expect(result, `seed ${seed}`).toEqual(after);
  }
});

test("one word stays one change in a long document with other formatting", () => {
  const lines = Array.from({ length: 5_000 }, (_, line) => `* Step ${line}`);
  const base = lines.join("\n");
  const shown = base.replaceAll("* ", "- ");
  const theirs = mergeText({ base, mine: shown, theirs: base.replace("Step 9\n", "Step nine\n") }, { keep: "theirs" }).text;
  expect(mergeText({ base: shown, mine: shown + " again", theirs })).toEqual({
    text: shown.replace("Step 9\n", "Step nine\n") + " again",
    bothKept: false,
  });
});

test("a long document rewritten from top to bottom is merged in time", () => {
  const lines = Array.from({ length: 20_000 }, (_, line) => `Line ${line} of the maintenance log.`);
  const base = lines.join("\n");
  const rewritten = lines.map((line) => line.toUpperCase()).join("\n");
  const started = performance.now();
  const { text } = merge(base + " Checked.", rewritten, base);
  const both = merge(base.replaceAll("Line", "Row"), rewritten, base);
  /* It takes under a second. A way that gets much slower with length took a minute. */
  expect(performance.now() - started).toBeLessThan(10_000);
  expect(text).toContain("Checked.");
  expect(text).toContain("LINE 19999");
  expect(both.text).toContain("Row 19999");
  expect(both.text).toContain("LINE 19999");
});
