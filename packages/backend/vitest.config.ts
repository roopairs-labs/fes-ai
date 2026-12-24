import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "edge-runtime",
    // The access gate fails closed when FES_ACCESS_MODE is unset. Existing
    // suites test the open product, so they run in explicit public mode;
    // convex/membership tests stub the mode they need per test.
    env: { FES_ACCESS_MODE: process.env.FES_ACCESS_MODE ?? "public" },
    include: [
      "convex/slots/**/*.test.ts",
      "convex/modelKeys.test.ts",
      "convex/freeTier.test.ts",
      "convex/connectors/**/*.test.ts",
      "convex/fes/**/*.test.ts",
      "convex/agentKit/**/*.test.ts",
      "convex/procurement/**/*.test.ts",
      "convex/serviceRequests/**/*.test.ts",
      "convex/membership/**/*.test.ts",
      "convex/modulePreferences/**/*.test.ts",
      "convex/workspaceModules/**/*.test.ts",
      "convex/sharing/**/*.test.ts",
      "convex/uploads/**/*.test.ts",
      "convex/chat/**/*.test.ts",
    ],
  },
});
