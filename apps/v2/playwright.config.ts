import { defineConfig, devices } from "@playwright/test";

import { baseURL, webServer } from "./e2e/support/server";

/* Browser tests live in e2e/ and are named *.e2e.ts. The suffix is the
   contract: `bun test` claims every *.test.* and *.spec.* file under this
   app, and a Playwright file run by Bun fails. CI runs each project as its
   own job (.github/workflows/ci.yml). */
export default defineConfig({
  testDir: "./e2e",
  testMatch: "**/*.e2e.ts",
  outputDir: "./test-results",
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  /* No upload-artifact on the org's allow-list, so the job log is the
     evidence: annotations on the PR plus the full list. */
  reporter: process.env.CI ? [["github"], ["list"]] : "list",
  use: {
    baseURL,
    trace: "retain-on-failure",
  },
  projects: [
    { name: "chromium", use: { ...devices["Desktop Chrome"] } },
    { name: "webkit", use: { ...devices["Desktop Safari"] } },
  ],
  webServer,
});
