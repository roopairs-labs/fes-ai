import { describe, expect, test } from "vitest";

import { numbersNobodyWrote, randomFrom, randomNumbers, retyped } from "./randomNumbers.fixtures";
import { applyEditsSince, applyFindReplaceEdits } from "./textMatch";

const edit = (content: string, ...edits: [find: string, replace: string][]) =>
  applyFindReplaceEdits(
    content,
    edits.map(([find, replace]) => ({ find, replace })),
  );

describe("where an edit is made", () => {
  test("inside a longer number or word it changes nothing, and the model is told why", () => {
    for (const [content, find] of [
      ["Milk: 60 gallons", "Milk: 6"],
      ["Milk: 6.5 gallons", "Milk: 6"],
      ["Milk: 16 gallons", "6 gallons"],
      ["Freezer: -4 F", "4 F"],
      ["| Cooler 12 | 38 F |", "Cooler 1"],
      ["- 10 fans\n- 2 belts", "- 1"],
      ['<td width="60">6</td>', 'width="6'],
      ["two gallons", "gallon"],
    ]) {
      expect(edit(content, [find, "new"]), find).toEqual({
        ok: false,
        applied: 0,
        failed: [{ find, reason: expect.stringContaining("longer word or number") }],
        content,
      });
    }
  });

  test("a whole word is found next to a longer one that has it inside", () => {
    expect(edit("Oil: 16 gallons\nMilk: 6 gallons", ["6 gallons", "8 gallons"])).toMatchObject({
      ok: true,
      content: "Oil: 16 gallons\nMilk: 8 gallons",
    });
  });

  test("code and punctuation right beside it don't matter", () => {
    expect(edit("a{margin:12px;color:#fff}", ["12px", "8px"]).content).toBe("a{margin:8px;color:#fff}");
    expect(edit("const x = theme.color;", ["const x = theme", "const y = palette"]).content).toBe("const y = palette.color;");
    expect(edit("**6** gallons (6 of them).", ["**6** gallons (6", "**8** gallons (8"]).content).toBe("**8** gallons (8 of them).");
  });

  test("the new text can't run into the number beside it", () => {
    expect(edit("Milk: 6", ["Milk: ", "Milk: 1"])).toMatchObject({ ok: false, applied: 0, content: "Milk: 6" });
    expect(edit("5 or 6", ["or ", ""])).toMatchObject({ ok: true, content: "5 6" });
    expect(edit("5 6", [" ", ""])).toMatchObject({ ok: false, content: "5 6" });
  });

  test("a later edit in one call doesn't match inside what an earlier one wrote", () => {
    expect(edit("Milk: 6 gallons", ["6 gallons", "60 gallons"], ["Milk: 6", "Milk: 8"])).toMatchObject({
      ok: false,
      applied: 1,
      content: "Milk: 60 gallons",
    });
  });

  test("quotes and dashes a model copies wrong still match", () => {
    expect(edit("the \u201cbig\u201d  one \u2013 6", ['"big" one - 6', "the small one"]).content).toBe("the the small one");
  });
});

test("the text can change before an edit arrives, and no number is stored that nobody wrote", () => {
  let [made, refused] = [0, 0];
  for (let seed = 1; seed <= 10_000; seed += 1) {
    const random = randomFrom(seed);
    const shown = randomNumbers(random);
    const current = retyped(random, shown);
    /* The model finds any piece of what it was shown, not only whole words. */
    const edits = Array.from({ length: 1 + random(3) }, () => {
      const start = random(shown.length);
      const find = shown.slice(start, start + 1 + random(12));
      return { find, replace: random(3) ? retyped(random, find) : "9" };
    });
    const meant = applyFindReplaceEdits(shown, edits);
    for (const known of [shown, current]) {
      const { applied, content, failed, ok } = applyEditsSince({ shown: known, current, isCode: random(2) === 0 }, edits);
      const wrote = known === shown ? meant.content : applyFindReplaceEdits(current, edits).content;
      expect(numbersNobodyWrote(content, current, wrote), `seed ${seed}`).toEqual([]);
      expect(ok).toBe(failed.length === 0);
      if (applied === 0) expect(content).toBe(current);
      if (known === shown && meant.applied > 0) applied > 0 ? (made += 1) : (refused += 1);
    }
  }
  expect(made).toBeGreaterThan(1_000);
  expect(refused).toBeGreaterThan(150);
});
