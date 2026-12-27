import { beforeEach, expect, test, vi } from "vitest";

/* Every sum in a reply runs on the same calculator, so each one has to find it
   just as the first one did. */

let calculate: (expression: string) => unknown;

beforeEach(async () => {
  // A fresh copy of the calculator, as a newly started runtime loads it.
  vi.resetModules();
  const { createCalculatorTool } = await import("./math");
  const { execute } = createCalculatorTool({ onResult: async () => {} });
  calculate = (expression) => execute!({ expression }, { toolCallId: "call-1", messages: [], context: undefined });
});

test("ordinary sums", async () => {
  expect(await calculate("2+2")).toEqual({ result: "4" });
  expect(await calculate("1/3")).toEqual({ result: "0.333333333333" });
  expect(await calculate("sqrt(-4)")).toEqual({ result: "2i" });
});

test.each(['config({ number: "Fraction" })', "config({ relTol: 0.9, absTol: 0.5 })", 'createUnit("zz")', "import({ zz: 1 })"])(
  "the calculator stays as it is: %s",
  async (expression) => {
    expect(await calculate(expression)).toEqual({ error: expect.stringMatching(/^\w+ is disabled$/) });
    expect(await calculate("1/3")).toEqual({ result: "0.333333333333" });
    expect(await calculate("5 == 6")).toEqual({ result: "false" });
  },
);
