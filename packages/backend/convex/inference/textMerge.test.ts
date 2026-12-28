import { describe, expect, test } from "vitest";

import { changesBetween, mergeText, wordsOf } from "./textMerge";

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

/* A small random number generator, so a failure can be run again. */
function randomFrom(seed: number) {
  let state = seed;
  return (below: number) => {
    state = (state * 1103515245 + 12345) & 0x7fffffff;
    return (state >> 8) % below;
  };
}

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
