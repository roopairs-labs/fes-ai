// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { describe, expect, test } from "bun:test";

import { documentPath, threadSharePath, visualPath } from "./share";
import { redactTelemetry } from "./telemetry";

const TOKEN = "sample_invite_".padEnd(43, "x");
const LINK = `https://fes.ai/invite/${TOKEN}#qty=2`;
const CLEAN = "https://fes.ai/invite/[token]";

describe("every object is scrubbed the way JSON writes it", () => {
  test("a browser timing entry, which shows no fields until it is written", () => {
    const entry = performance.mark(LINK);
    expect(Object.keys(entry)).toEqual([]);
    expect(JSON.stringify(entry)).toContain(TOKEN);

    const { name, entryType } = redactTelemetry(entry);
    expect({ name, entryType }).toEqual({ name: CLEAN, entryType: "mark" });
  });

  test("an object made from a class", () => {
    class Visit {
      page = LINK;
      earlier = [new URL(LINK)];
    }
    expect(redactTelemetry<unknown>(new Visit())).toEqual({ page: CLEAN, earlier: [CLEAN] });
  });

  test("anything without an address in it comes out the same", () => {
    const log = { at: new Date(0), ok: true, count: 3, none: null, list: [1, "two"], nested: { a: "b" } };
    expect(JSON.stringify(redactTelemetry(log))).toBe(JSON.stringify(log));
    expect(redactTelemetry(undefined)).toBeUndefined();
  });
});

describe("a shared link is counted without its token", () => {
  const CODE = "aB3dE5fG7hJ9";

  test.each([
    ["a chat", threadSharePath(CODE), "/share/[token]"],
    ["a chat's transcript", `${threadSharePath(CODE)}/raw`, "/share/[token]/raw"],
    ["a document", documentPath(CODE), "/doc/[token]"],
    ["a visual", visualPath(CODE), "/visual/[token]"],
  ])("%s", (_what: string, path: string, clean: string) => {
    const seen = { $current_url: `https://fes.ai${path}?from=chat`, $pathname: path };
    expect(redactTelemetry(seen)).toEqual({ $current_url: `https://fes.ai${clean}?from=chat`, $pathname: clean });
    expect(redactTelemetry(encodeURIComponent(path))).not.toContain(CODE);
  });
});
