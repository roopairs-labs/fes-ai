import { configDefaults, defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "edge-runtime",
    // The access gate fails closed when FES_ACCESS_MODE is unset. Existing
    // suites test the open product, so they run in explicit public mode;
    // convex/membership tests stub the mode they need per test.
    env: { FES_ACCESS_MODE: process.env.FES_ACCESS_MODE ?? "public" },
    include: ["convex/**/*.test.ts"],
    // This one uses bun:test and runs under `bun test`.
    exclude: [...configDefaults.exclude, "convex/lockedPolicy.test.ts"],
    // The first test in a file also loads the backend's modules, about a
    // second of work. On a busy CI machine that alone can pass Vitest's
    // default of 5 seconds.
    testTimeout: 30_000,
  },
});
