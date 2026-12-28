// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { expect, test } from "bun:test";

import { layoutBarNames, leaningDrop } from "./bar-names";

const KITCHENS = ["Northgate Food Hall", "Harbor Point Cafe", "Elm Street", "Lakeside Commissary", "Pine and Third", "Riverside North", "Riverside South", "Old Mill Bakery"];
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
/** Every letter as wide as an average one at the size axes are written in. */
const widthOf = (text: string) => text.length * 5.5;
const layout = (names: string[], plot: number) => layoutBarNames(names, { band: plot / names.length, left: 45 }, widthOf);
const whole = (names: string[], lines: string[][]) => expect(lines.map((name) => name.join(" "))).toEqual(names);

test("names lie flat while every word fits under its bar", () => {
  const { angle, lines, every, depth } = layout(KITCHENS, 491);
  expect({ angle, every, depth }).toEqual({ angle: 0, every: 1, depth: 24 });
  expect(lines[0]).toEqual(["Northgate", "Food Hall"]);
  whole(KITCHENS, lines);
});

test("names lean when a word is wider than its bar's share", () => {
  for (const [names, plot] of [[MONTHS, 491], [MONTHS, 281], [KITCHENS, 281]] as const) {
    const { angle, lines, every } = layout([...names], plot);
    expect({ angle, every }).toEqual({ angle: -45, every: 1 });
    whole([...names], lines);
    const thickest = Math.max(...lines.map((name) => name.length)) * 12;
    expect(thickest).toBeLessThanOrEqual((plot / names.length) * Math.SQRT1_2);
  }
});

test("a leaning name stays on the card, however many lines it takes", () => {
  const names = ["Walk-in cooler evaporator fan motor assembly, north dock", "Combination oven", "Dishwasher", "Fryer", "Ice machine", "Griddle"];
  const leaning = Array.from({ length: 90 }, (_, index) => 280 + index * 5)
    .map((plot) => ({ band: plot / names.length, ...layout(names, plot) }))
    .filter(({ angle }) => angle === -45);
  expect(leaning.some(({ lines }) => lines[0].length > 2)).toBe(true);
  for (const { band, lines } of leaning) {
    const widest = Math.max(...lines.flat().map(widthOf));
    const thick = Math.max(...lines.map((name) => name.length)) * 12;
    expect((widest + thick / 2) * Math.SQRT1_2).toBeLessThanOrEqual(45 + band / 2);
  }
});

test("a leaning name of several lines has room to start lower", () => {
  const [one, two] = [["Combination", "Dishwasher", "Fryer"], ["Combination oven", "Dishwasher", "Fryer"]].map((names) =>
    layoutBarNames(names, { band: 40, left: 45 }, widthOf),
  );
  expect([one.angle, two.angle]).toEqual([-45, -45]);
  expect([one.lines[0].length, two.lines[0].length]).toEqual([1, 2]);
  expect(two.depth - one.depth).toBeCloseTo(2 * leaningDrop(2));
});

test("names stand upright when leaning ones wouldn't fit", () => {
  const { angle, lines, every } = layout(KITCHENS, 211);
  expect({ angle, every }).toEqual({ angle: -90, every: 1 });
  whole(KITCHENS, lines);
});

test("the longest names the chart tool takes stay whole", () => {
  const names = Array.from({ length: 12 }, (_, index) => `Store ${index + 10}, lower level prep kitchen and bakery`);
  for (const plot of [491, 281, 211]) whole(names, layout(names, plot).lines);
});

test("bars thinner than a line of text are named at even steps", () => {
  const stores = Array.from({ length: 30 }, (_, index) => `Store ${index + 1}`);
  expect(layout(stores, 281)).toMatchObject({ angle: -90, every: 2 });
  expect(layout(stores, 491)).toMatchObject({ angle: -90, every: 1 });
});
