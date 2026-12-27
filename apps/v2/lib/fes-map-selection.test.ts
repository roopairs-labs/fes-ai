// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { beforeEach, describe, expect, test } from "bun:test";

import { mapSelection, selectMapCompany } from "./fes-map-selection";

beforeEach(() => selectMapCompany(null));

/* The map goes to a picked company once per selection object, so whether a
   repeat makes a new one decides whether the map moves again. */
describe("picking the company that is already highlighted", () => {
  test("from the list, it is a new pick, so a map that was moved goes back to the pin", () => {
    selectMapCompany({ viewId: "v", slug: "a", from: "list" });
    const first = mapSelection();
    selectMapCompany({ viewId: "v", slug: "a", from: "list" });
    expect(mapSelection()).toEqual(first);
    expect(mapSelection()).not.toBe(first);
  });

  test("from the map, nothing changes", () => {
    selectMapCompany({ viewId: "v", slug: "a", from: "map" });
    const first = mapSelection();
    selectMapCompany({ viewId: "v", slug: "a", from: "map" });
    expect(mapSelection()).toBe(first);
  });
});
