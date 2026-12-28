import { all, create } from "mathjs";

// A locked-down mathjs instance. `import` and `createUnit` can mutate the
// instance's global state, so we stub them out; everything else (algebra,
// calculus, units, statistics, big numbers) stays available for the model.
export const math = create(all, {});
math.import(
  {
    import: function disabledImport() {
      throw new Error("import is disabled");
    },
    createUnit: function disabledCreateUnit() {
      throw new Error("createUnit is disabled");
    },
  },
  { override: true },
);

// `config` and `typed` hold the settings and types every sum shares. mathjs
// reads them itself, so only what an expression sees gets a stub.
const { mathWithTransform } = (
  math as unknown as { expression: { mathWithTransform: Record<string, unknown> } }
).expression;
for (const name of ["config", "typed"]) {
  Object.defineProperty(mathWithTransform, name, {
    value: function disabled() {
      throw new Error(`${name} is disabled`);
    },
  });
}

export type MathEngine = typeof math;
