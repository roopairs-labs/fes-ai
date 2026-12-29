import { describe, expect, test } from "vitest";

import { example } from "./mock.fixtures";
import { brokenRule } from "./rules";
import type { GetReplacementsOutput } from "./sheet/wire";

/* The published two-step chain, FQP-7001 to 7002 to 7003, changed one way at a time. */

type Part = Extract<GetReplacementsOutput["chain"][number]["to"], { kind: "part" }>;
type Confirmed = Extract<GetReplacementsOutput["replacement"], { certainty: "confirmed" }>;
type Body = GetReplacementsOutput & { replacement: Confirmed & { value: Part }; chain: { to: Part }[] };

const changed = (change: (body: Body) => void) => {
  const body = structuredClone(example("replacement-one-way-chain").response) as unknown as Body;
  change(body);
  return brokenRule("get_replacements", body);
};

describe("a replacement answer against its chain", () => {
  test("as published", () => {
    expect(changed(() => {})).toBeNull();
  });

  test.each<[string, (body: Body) => void]>([
    ["orders the number partway along", (body) => (body.replacement.value = body.chain[0]!.to)],
    ["has a last step that doesn't connect", (body) => (body.chain[1]!.from.id = "pt_0000000000000000")],
    ["orders a quantity the chain doesn't give", (body) => (body.replacement.value.quantity = 2)],
    ["leaves out rework a step names", (body) => (body.replacement.value.rework = [])],
    ["adds rework no step names", (body) => body.replacement.value.rework.push("Drill a hole.")],
    ["claims a better swap than a step has", (body) => (body.replacement.value.interchange = "two_way")],
    ["cites a source that isn't the last step's", (body) => (body.replacement.source.locator = "Page 9")],
    ["carries a date newer than the oldest step", (body) => (body.replacement.checkedAt = "2026-12-14")],
    ["orders a part with no chain behind it", (body) => (body.chain = [])],
    ["shows one part under two numbers", (body) => (body.replacement.value.part.partNumber = "FQP-7999")],
  ])("%s", (_why, change) => {
    expect(changed(change)).toMatch(/^replacement: /);
  });

  test("a chain that doesn't connect is refused even with nothing confirmed", () => {
    expect(
      changed((body) => {
        Object.assign(body, { replacement: { certainty: "unknown" } });
        body.chain.shift();
      }),
    ).toMatch(/^replacement: /);
  });

  test("quantities multiply through the steps", () => {
    const ordering = (quantity: number) =>
      changed((body) => {
        body.chain[0]!.to.quantity = 2;
        body.chain[1]!.to.quantity = 3;
        body.replacement.value.quantity = quantity;
      });
    expect(ordering(6)).toBeNull();
    expect(ordering(3)).toMatch(/^replacement: /);
  });

  test("an unstated quantity stays unstated", () => {
    expect(
      changed((body) => {
        body.chain[0]!.to.quantity = null;
        body.replacement.value.quantity = null;
      }),
    ).toBeNull();
  });
});
