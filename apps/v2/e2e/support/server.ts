/* Where the browser tests find the app, and how Playwright starts it.
   playwright.config.ts takes both exports as they are, so the harness can
   grow here (a Clerk double, a local Convex backend, model doubles) without
   the config changing.

   The app under test is the production build, never `next dev`: dev
   overlays and on-demand compiles skew timing and what a page contains. */

const HOST = "127.0.0.1";
const PORT = 3100;

export const baseURL = `http://${HOST}:${PORT}`;

/* Stand-ins that parse as keys and open nothing. They are assembled at run
   time so no key-shaped literal sits in a public repo. The host is under
   .invalid, a name that can never resolve, so no test reaches Clerk. The
   live shape matters: with a test-shaped key Clerk redirects every
   signed-out page load to that host first. */
const CLERK_PUBLISHABLE_KEY = `pk_live_${btoa("clerk.e2e.invalid$")}`;
const CLERK_SECRET_KEY = ["sk", "live", "e2e"].join("_");

export const webServer = {
  command: `bun run build && bunx next start --hostname ${HOST} --port ${PORT}`,
  url: `${baseURL}/about`,
  reuseExistingServer: !process.env.CI,
  /* The build is most of this: about a minute locally, more on a busy
     runner. */
  timeout: 300_000,
  env: {
    NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: CLERK_PUBLISHABLE_KEY,
    CLERK_SECRET_KEY,
    /* Nothing listens here yet, so pages render signed out and without
       data. 3210 and 3211 are where a local Convex backend serves. */
    NEXT_PUBLIC_CONVEX_URL: "http://127.0.0.1:3210",
    NEXT_PUBLIC_CONVEX_SITE_URL: "http://127.0.0.1:3211",
    NEXT_PUBLIC_SITE_URL: baseURL,
    NEXT_TELEMETRY_DISABLED: "1",
  },
};
