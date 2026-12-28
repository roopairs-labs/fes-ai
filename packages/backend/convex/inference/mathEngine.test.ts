import { describe, expect, test, vi } from "vitest";

/* Every sum in a reply runs on one mathjs instance (mathEngine.ts). */

type Calculator = ReturnType<typeof import("./math").createCalculatorTool>;

const call = async (tool: Calculator, expression: string) =>
  await tool.execute!({ expression }, { toolCallId: "call-1", messages: [] } as never);

/** Two calculators on a newly loaded instance. */
async function calculators() {
  vi.resetModules();
  const { createCalculatorTool } = await import("./math");
  const make = () => createCalculatorTool({ onResult: async () => {} });
  return { first: make(), second: make() };
}

describe("the calculator", () => {
  test("answers ordinary sums", async () => {
    const { first, second } = await calculators();
    expect(await call(first, "2+2")).toEqual({ result: "4" });
    expect(await call(second, "1/3")).toEqual({ result: "0.333333333333" });
    expect(await call(second, "sqrt(-4)")).toEqual({ result: "2i" });
  });

  test("keeps the same settings for every sum", async () => {
    const { first, second } = await calculators();
    expect(await call(first, 'config({number: "Fraction"})')).toEqual({ error: "config is disabled" });
    expect(await call(second, "1/3")).toEqual({ result: "0.333333333333" });
    expect(await call(second, "5 == 6")).toEqual({ result: "false" });
  });

  test.each([
    ["19.999999999 < 20", "true"],
    ["1000000.005 > 1000000", "true"],
    ["1e-16 > 0", "false"],
    ["factorial(bignumber(30))", "2.65252859812e+32"],
    ["eigs([1, 2; 2, 1]).values", "[-1, 3]"],
  ])("uses mathjs's own settings: %s", async (expression, result) => {
    const { first } = await calculators();
    expect(await call(first, expression)).toEqual({ result });
  });

  test("keeps the same kinds of numbers for every sum", async () => {
    const { first, second } = await calculators();
    expect(await call(first, "typed.clear()")).toHaveProperty("error");
    expect(await call(second, "1/3")).toEqual({ result: "0.333333333333" });
    expect(await call(second, "sqrt(2)")).toEqual({ result: "1.41421356237" });
  });

  test("keeps the same functions and units for every sum", async () => {
    const { first } = await calculators();
    expect(await call(first, 'createUnit("crate")')).toEqual({ error: "createUnit is disabled" });
    expect(await call(first, "import({crate: 1})")).toEqual({ error: "import is disabled" });
  });
});
