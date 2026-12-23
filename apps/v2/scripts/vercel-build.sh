#!/usr/bin/env bash
# Vercel build for apps/v2 (project Root Directory = apps/v2). See
# docs/fes/LAUNCH.md.
#
# With CONVEX_DEPLOY_KEY set (Production, and Preview if a preview deploy key
# is added), the Convex backend is pushed first and the web app is built
# against that deployment's URL, so functions and UI ship together. A
# Production build without the key fails instead of shipping UI that calls
# functions the backend doesn't have yet.
set -euo pipefail

cd "$(dirname "$0")/.."

if [ -n "${CONVEX_DEPLOY_KEY:-}" ]; then
  cd ../../packages/backend
  exec bunx convex deploy -y \
    --cmd "cd ../../apps/v2 && bun run build" \
    --cmd-url-env-var-name NEXT_PUBLIC_CONVEX_URL
fi

if [ "${VERCEL_ENV:-}" = "production" ]; then
  echo "CONVEX_DEPLOY_KEY is not set for the Production environment." >&2
  echo "Add the Convex production deploy key in Vercel, then redeploy." >&2
  exit 1
fi

exec bun run build
