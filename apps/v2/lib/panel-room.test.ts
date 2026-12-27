// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { expect, test } from "bun:test";

import { widestBesideChat } from "./panel-room";

test.each([
  ["on a tablet held upright, the panel covers the chat", 487, null],
  ["one pixel short of room for both, it still does", 679, null],
  ["with just enough room, the panel gets its least width", 680, 320],
  ["with more room, the chat keeps 360px and the panel may have the rest", 1000, 640],
])("%s", (_name: string, row: number, widest: number | null) => {
  expect(widestBesideChat(row)).toBe(widest);
});
