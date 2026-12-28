// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { expect, test } from "bun:test";

import { markerFor, type Marked } from "./map-focus";

const marked = (name: string, ...numbers: number[]) => ({ element: name as unknown as HTMLElement, numbers }) satisfies Marked;

test("the focus goes to whatever stands for the first company that still has a pin or a bubble", () => {
  const onMap = [marked("bubble of 1 and 4", 1, 4), marked("pin 2", 2), marked("pin 6", 6)];

  expect(markerFor(onMap, [4])).toBe(onMap[0].element);
  expect(markerFor(onMap, [3, 6, 2])).toBe(onMap[2].element);
  expect(markerFor(onMap, [5])).toBeUndefined();
});
