import { defineConfig, devices } from "@playwright/test";

import { baseURL, webServer } from "./e2e/support/server";

export default defineConfig({
  testDir: "./e2e",
  /* Not .test.ts or .spec.ts: `bun test` runs every file named like that under
     this app, and a Playwright file fails there. */
  testMatch: "**/*.e2e.ts",
  /* Playwright's own limit is 30 seconds. On GitHub's runners the slowest
     tests take up to 28, so a slow runner would fail them. */
  timeout: 60_000,
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [["github"], ["list"]] : "list",
  use: {
    baseURL,
    trace: "retain-on-failure",
    /* The production build installs public/sw.js, and a request that goes
       through a service worker skips page.route. */
    serviceWorkers: "block",
  },
  projects: [
    { name: "chromium", use: { ...devices["Desktop Chrome"] } },
    { name: "webkit", use: { ...devices["Desktop Safari"] } },
  ],
  webServer,
});
