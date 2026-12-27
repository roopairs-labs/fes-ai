const PORT = 3100;

/* Not 127.0.0.1. Next renames loopback hosts to `localhost` inside the proxy,
   so on a server bound to 127.0.0.1 the same-URL rewrite Clerk makes there
   looks like another origin, and Next forwards every page request back to
   itself until it times out. */
export const baseURL = `http://localhost:${PORT}`;

/* .invalid never resolves (RFC 2606), so no test can reach Clerk. */
export const CLERK_HOST = "clerk.e2e.invalid";

/** Builds and serves the app the way production does, with stand-in keys. */
export const webServer = {
  command: `bun run build && bunx next start --port ${PORT}`,
  url: baseURL,
  reuseExistingServer: !process.env.CI,
  timeout: 300_000,
  /* Build errors go to stdout, which Playwright hides by default. */
  stdout: "pipe" as const,
  env: {
    /* Assembled here so that nothing key-shaped sits in a public repo. "live"
       because with a test key Clerk first redirects a signed-out visitor to
       its own host. */
    NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: `pk_live_${btoa(`${CLERK_HOST}$`)}`,
    CLERK_SECRET_KEY: ["sk", "live", "e2e"].join("_"),
    NEXT_PUBLIC_CONVEX_URL: "http://127.0.0.1:3210",
    NEXT_PUBLIC_CONVEX_SITE_URL: "http://127.0.0.1:3211",
    NEXT_PUBLIC_SITE_URL: baseURL,
    NEXT_TELEMETRY_DISABLED: "1",
  },
};
