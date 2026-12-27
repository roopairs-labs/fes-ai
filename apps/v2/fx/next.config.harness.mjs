/* Harness overlay: the real app, with Clerk and the Convex client swapped for
   test doubles so every screen renders without keys. Inert in this folder. To
   use it, copy it to apps/v2/next.config.mjs in a scratch worktree, where it
   wins over next.config.ts. Never commit it there: that would ship the app
   with fake sign-in. */
const nextConfig = {
  experimental: { turbopackFileSystemCacheForDev: false },
  typescript: { ignoreBuildErrors: true },
  env: {
    NEXT_PUBLIC_APP_VERSION: "fx-harness",
    NEXT_PUBLIC_APP_ENV: "development",
    NEXT_PUBLIC_SITE_URL: "http://localhost:3100",
    NEXT_PUBLIC_CONVEX_URL: "https://fx-harness.invalid",
    NEXT_PUBLIC_CONVEX_SITE_URL: "https://fx-harness-site.invalid",
  },
  turbopack: {
    resolveAlias: {
      "@clerk/nextjs": "./fx/clerk.tsx",
      "@clerk/nextjs/server": "./fx/clerk-server.ts",
      "convex/react": "./fx/convex-react.ts",
    },
  },
};

export default nextConfig;
