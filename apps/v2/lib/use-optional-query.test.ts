// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { anyApi } from "convex/server";

import { optionalQueryKey } from "./use-optional-query";

describe("useOptionalQuery memo key", () => {
  test("api references are fresh objects on every read", () => {
    // The root cause of the release 2 home-chat crash: memoizing on the
    // reference itself recomputed every render.
    expect(anyApi.freeTier.usage.status).not.toBe(anyApi.freeTier.usage.status);
  });

  test("key is stable for the same query and args across reads", () => {
    const a = optionalQueryKey(anyApi.freeTier.usage.status as never, { day: "2026-12-23" });
    const b = optionalQueryKey(anyApi.freeTier.usage.status as never, { day: "2026-12-23" });
    expect(a).toBe(b);
    expect(a).not.toBe(optionalQueryKey(anyApi.freeTier.usage.status as never, { day: "2026-12-24" }));
    expect(a).not.toBe(optionalQueryKey(anyApi.other.query as never, { day: "2026-12-23" }));
  });

  test("the memo does not depend on the query reference itself", () => {
    const src = readFileSync(join(process.cwd(), "lib", "use-optional-query.ts"), "utf8");
    expect(src).toContain("[key],");
    expect(src).not.toContain("[query, key]");
  });
});
