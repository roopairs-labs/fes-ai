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

  test("keeps the same functions and units for every sum", async () => {
    const { first } = await calculators();
    expect(await call(first, 'createUnit("crate")')).toEqual({ error: "createUnit is disabled" });
    expect(await call(first, "import({crate: 1})")).toEqual({ error: "import is disabled" });
  });
});
