import type { NextConfig } from "next";

import { assertNoDemoUserInProduction } from "./lib/demo-mode";
import { framePolicy } from "./lib/frame-policy";

/* Fail the build, so it never goes live, when the shared demo user is set on
   the production deployment. */
assertNoDemoUserInProduction(process.env);

const nextConfig: NextConfig = {
  /* Turbopack keeps a filesystem cache in .next between dev sessions, on by
     default since Next 16.1. It is not bounded, and it does not prune: over
     about two and a half weeks this one reached 21GB across 13,000 files,
     with another 90,000 stale HMR chunks beside it. Every compile then does
     its I/O across all of that — and on Windows, through the antivirus
     scanning it — which is how the dev server ends up wedged on "compiling"
     until it gets restarted.

     Recompiling from source instead costs a slower first load and nothing
     after that. Deleting the cache alone doesn't hold: it grows straight
     back. Run `bun run clean` if .next ever needs resetting anyway. */
  experimental: {
    turbopackFileSystemCacheForDev: false,
    /* Vercel puts the last build's cache back before every build, and
       Turbopack can then ship that build's globals.css with this build's
       pages, without an error (vercel/next.js#100292). */
    turbopackFileSystemCacheForBuild: false,
  },
  /* Set only by CI's browser jobs: the `check` job typechecks the same
     commit, and doing it again adds about 20 seconds to each of them. */
  typescript: {
    ignoreBuildErrors: process.env.E2E_SKIP_TYPECHECK === "1",
  },
  env: {
    NEXT_PUBLIC_APP_VERSION:
      process.env.VERCEL_GIT_COMMIT_SHA ??
      process.env.VERCEL_DEPLOYMENT_ID ??
      process.env.GIT_COMMIT_SHA ??
      `dev-${Date.now()}`,
    NEXT_PUBLIC_APP_ENV: process.env.VERCEL_ENV ?? "development",
    /* The public origin behind canonical URLs, the sitemap and share
       metadata (lib/site.ts). Set it explicitly anywhere but Vercel, where
       the production domain fills in for it. */
    NEXT_PUBLIC_SITE_URL:
      process.env.NEXT_PUBLIC_SITE_URL ||
      (process.env.VERCEL_PROJECT_PRODUCTION_URL
        ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`
        : "http://localhost:3000"),
  },
  /* Next blocks cross-origin requests to dev assets, which kills HMR and
     the overlay when browsing through a proxy or another device. List those
     hosts, comma-separated, in DEV_ALLOWED_ORIGINS. */
  allowedDevOrigins: (process.env.DEV_ALLOWED_ORIGINS ?? "")
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean),
  redirects: async () => [
    /* Pages that came with the template and are gone. Bookmarks, search results
       and old emails still point at them. */
    { source: "/about/slots", destination: "/about", permanent: true },
    { source: "/platinum", destination: "/pricing", permanent: true },
    /* Settings used to have a Connectors and an Integrations section. Both are
       the Integrations page now, and Skills moved from there into Settings.
       ?section=mcp-servers is where a vendor's sign-in comes back to when it
       ran in the same tab. Temporary on purpose: browsers keep a permanent
       redirect for good, which would strand people if a release is rolled
       back. */
    {
      source: "/settings",
      has: [{ type: "query", key: "section", value: "mcp-servers" }],
      destination: "/integrations",
      permanent: false,
    },
    { source: "/settings/connectors", destination: "/integrations", permanent: false },
    { source: "/settings/integrations", destination: "/integrations", permanent: false },
    /* Team was a page of its own until it moved into Settings. */
    { source: "/team", destination: "/settings/members", permanent: false },
    {
      source: "/integrations",
      has: [{ type: "query", key: "s" }],
      destination: "/settings/skills",
      permanent: false,
    },
  ],
  /* Where a frame on a page may go (lib/frame-policy.ts). Not on the two
     frame documents, which send a policy of their own. */
  headers: async () => [
    {
      source: "/((?!_next/|artifact-frame$|mermaid-frame$).*)",
      headers: [
        {
          key: "Content-Security-Policy",
          value: framePolicy(process.env.VERCEL_ENV),
        },
      ],
    },
  ],
};

export default nextConfig;
