const PORT = 3100;

/* Not 127.0.0.1. Next renames loopback hosts to `localhost` inside the proxy,
   so on a server bound to 127.0.0.1 the same-URL rewrite Clerk makes there
   looks like another origin, and Next forwards every page request back to
   itself until it times out. */
export const baseURL = `http://localhost:${PORT}`;

/** The local Convex backend, and the port its HTTP actions answer on. */
export const CONVEX_URL = "http://127.0.0.1:3210";
export const CONVEX_SITE_URL = "http://127.0.0.1:3211";

/** The stand-ins for every outside service (outside.ts). */
export const OUTSIDE_URL = "http://127.0.0.1:3190";

/* .invalid never resolves (RFC 2606), so no test can reach Clerk. */
export const CLERK_HOST = "clerk.e2e.invalid";

/** Starts the app and everything behind it. The app answers last, so once
 *  this address does, all of it is up. */
export const webServer = {
  command: "bun e2e/support/start.ts",
  url: baseURL,
  reuseExistingServer: !process.env.CI,
  timeout: 300_000,
  /* Build errors go to stdout, which Playwright hides by default. */
  stdout: "pipe" as const,
};
