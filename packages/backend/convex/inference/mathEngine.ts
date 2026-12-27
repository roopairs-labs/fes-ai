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

export type MathEngine = typeof math;
