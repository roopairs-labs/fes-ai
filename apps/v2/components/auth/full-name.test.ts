// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { expect, test } from "bun:test";

import { nameParts } from "./full-name";

test("the first word is the first name, and the rest stays together", () => {
  expect(nameParts("Dana Ortiz")).toEqual({ firstName: "Dana", lastName: "Ortiz" });
  expect(nameParts("  Dana   van der  Berg ")).toEqual({ firstName: "Dana", lastName: "van der Berg" });
});

test("a part that is missing isn't sent at all", () => {
  expect(Object.keys(nameParts("Dana"))).toEqual(["firstName"]);
  expect(nameParts("")).toEqual({});
  expect(nameParts("   ")).toEqual({});
});
