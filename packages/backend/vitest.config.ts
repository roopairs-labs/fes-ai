import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "edge-runtime",
    include: [
      "convex/slots/**/*.test.ts",
      "convex/modelKeys.test.ts",
      "convex/freeTier.test.ts",
      "convex/connectors/**/*.test.ts",
      "convex/fes/**/*.test.ts",
      "convex/agentKit/**/*.test.ts",
      "convex/serviceRequests/**/*.test.ts",
    ],
  },
});
