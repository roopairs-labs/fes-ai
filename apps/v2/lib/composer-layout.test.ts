// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { describe, expect, test } from "bun:test";

import { textNeedsOwnRow } from "./composer-layout";

/* "Ask anything" on a phone, and letters of about the same type. */
const PLACEHOLDER = 94;
const LETTER = 9;
const PADDING = 12;

/** The bar's shape after each letter of a draft, starting from an empty one. */
function typing(room: number, letters: number) {
  const shapes: boolean[] = [];
  for (let typed = 0; typed <= letters; typed += 1) {
    shapes.push(
      textNeedsOwnRow({
        room,
        placeholderWidth: PLACEHOLDER,
        textWidth: PADDING + typed * LETTER,
        hasBreak: false,
        expanded: shapes.at(-1) ?? false,
      }),
    );
  }
  return shapes;
}

const changes = (shapes: boolean[]) =>
  shapes.filter((shape, i) => i > 0 && shape !== shapes[i - 1]).length;

describe("the message bar's shape", () => {
  test("one row while the placeholder fits beside the controls", () => {
    expect(typing(120, 0)).toEqual([false]);
  });

  test("the text gets its own row when the controls leave no room for the placeholder", () => {
    for (const room of [PLACEHOLDER, 60, 0, -40]) expect(typing(room, 0)).toEqual([true]);
  });

  test("typing never collapses a bar whose controls leave no room", () => {
    for (const room of [PLACEHOLDER, 80, 60, 20]) {
      expect(changes(typing(room, 40))).toBe(0);
    }
  });

  test("a growing draft moves to its own row once, before it reaches the controls", () => {
    const shapes = typing(300, 60);
    expect(changes(shapes)).toBe(1);
    const moved = shapes.indexOf(true);
    expect(PADDING + (moved - 1) * LETTER).toBeLessThan(300);
  });

  test("deleting back to a short draft returns it to one row", () => {
    const at = (textWidth: number) =>
      textNeedsOwnRow({ room: 300, placeholderWidth: PLACEHOLDER, textWidth, hasBreak: false, expanded: true });
    expect(at(280)).toBe(true);
    expect(at(200)).toBe(false);
  });

  test("a line break always gets its own row", () => {
    expect(
      textNeedsOwnRow({ room: 900, placeholderWidth: PLACEHOLDER, textWidth: PADDING, hasBreak: true, expanded: false }),
    ).toBe(true);
  });
});
