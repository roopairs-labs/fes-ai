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

/** A set that goes past the chain's end: its part, so many of them, and one the chain never reached. */
function furtherSet({ part, interchange, rework }: Part, kept: number): Part {
  const added = { ...part, id: "pt_0000000000000004", partNumber: "FQP-7004" };
  const parts = [
    { part, quantity: kept },
    { part: added, quantity: 1 },
  ];
  return { kind: "set", parts, interchange, rework } as never;
}

/* The published chain with its order turned into a question no lookup takes,
   one option answering it. An option goes on from where the chain stops, so it
   can't take back anything the chain says. */
describe("a replacement option against its chain", () => {
  type Answer = Body["replacement"];
  const offering = (change: (answer: Answer, body: Body) => void) =>
    changed((body) => {
      const answer = structuredClone(body.replacement);
      change(answer, body);
      Object.assign(body, {
        replacement: { certainty: "depends_on", askFor: "other", options: [{ label: "White label", answer }] },
      });
    });

  test("one that goes where the chain goes", () => {
    expect(offering(() => {})).toBeNull();
  });

  test.each<[string, (answer: Answer, body: Body) => void]>([
    ["orders the number partway along", (answer, body) => (answer.value = body.chain[0]!.to)],
    ["orders the number asked about", (answer, body) => (answer.value.part = structuredClone(body.part) as never)],
    ["says to order the same number", (answer) => (answer.value = { kind: "none", why: "still_supplied" } as never)],
    ["leaves out rework a step names", (answer) => (answer.value.rework = [])],
    ["claims a better swap than a step has", (answer) => (answer.value.interchange = "two_way")],
    ["carries a date newer than the oldest step", (answer) => (answer.checkedAt = "2026-12-14")],
    ["shows one part under two numbers", (answer) => (answer.value.part.partNumber = "FQP-7999")],
    ["says nothing replaces it", (answer) => (answer.value = { kind: "none", why: "no_replacement" } as never)],
    ["orders the chain's part in another quantity", (answer) => (answer.value.quantity = 99)],
    ["adds rework no step names to the same order", (answer) => answer.value.rework.push("Fit a new harness.")],
    ["goes further and changes what it keeps", (answer) => (answer.value = furtherSet(answer.value, 99))],
  ])("one that %s", (_why, change) => {
    expect(offering(change)).toMatch(/^replacement: /);
  });

  test("one that goes a step further", () => {
    expect(offering((answer) => (answer.value = furtherSet(answer.value, 1)))).toBeNull();
  });

  test("with no chain, each option is what its own source says", () => {
    expect(
      offering((_answer, body) => {
        body.chain = [];
      }),
    ).toBeNull();
  });
});

/* A question has to lead somewhere: an input of the tool takes the reply, or an
   option already has an answer. */
describe("a question", () => {
  type Spec = { askFor: string; options: { answer: Record<string, unknown> }[] };
  const asking = (name: string, change: (spec: Spec) => void) => {
    const { tool, response } = example(name);
    const body = structuredClone(response) as { specs: { answer: Spec }[] };
    change(body.specs.find((spec) => "askFor" in spec.answer)!.answer);
    return brokenRule(tool, body);
  };
  const dontKnow = { certainty: "unknown", reasonCode: "source_does_not_say" };

  test.each(["voltage", "other", "model"])("no input takes (%s) needs an option with an answer", (askFor) => {
    const refused = /^question: /;
    expect(asking("part-spec-no-input", (spec) => Object.assign(spec, { askFor }))).toBeNull();
    expect(asking("part-spec-no-input", (spec) => Object.assign(spec, { askFor, options: [] }))).toMatch(refused);
    expect(
      asking("part-spec-no-input", (spec) => {
        spec.askFor = askFor;
        spec.options.forEach((option) => (option.answer = dontKnow));
      }),
    ).toMatch(refused);
  });

  test("sources that disagree are an answer to give", () => {
    expect(
      asking("part-spec-no-input", (spec) =>
        spec.options.forEach((option) => (option.answer = { certainty: "unknown", reasonCode: "sources_disagree" })),
      ),
    ).toBeNull();
  });

  test("an input takes may have no options", () => {
    const { tool, response } = example("part-depends-on-serial");
    const body = structuredClone(response) as { parts: { fit: Spec }[] };
    body.parts[0]!.fit.options = [];
    expect(brokenRule(tool, body)).toBeNull();
  });
});
