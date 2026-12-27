# Dependencies: pinned versus current

Status on 2026-12-27: **partial**. Work stopped on a Claude usage limit before any changelog was read.

- **Done:** installed and current versions, our call sites, the state of the Convex upgrade, and a first run of the CI steps on the unchanged tree.
- **Not done:** the changelog items that touch our code, for every package here. No upgrade was typechecked, tested or built. Nobody else has reviewed this file.
- **Next step:** read the Next 16.3.0 to 16.5.3 release notes against the call sites below, then run the CI steps and a production build on that upgrade alone.

## Versions

Installed versions come from `bun.lock` at e0aac3d. Current versions and dates come from the npm registry, read 2026-12-27 06:20 UTC. The source for each row is `https://registry.npmjs.org/<package>`.

| Package | Used in | Installed | Current | Stable releases between |
| --- | --- | --- | --- | --- |
| convex | all three | 1.52.0 (2026-12-17) | 1.52.0 | 0 |
| convex-test | backend | 0.0.76 (2026-12-03) | 0.0.76 | 0 |
| @clerk/nextjs | apps/v2 | 7.5.18 (2026-07-14) | 7.15.3 (2026-12-18) | 76 |
| @clerk/clerk-react | apps/console | 5.61.3 (2026-02-27) | deprecated, replaced by @clerk/react 6.22.4 (2026-12-18) | n/a |
| @clerk/themes | apps/v2, apps/console | 2.4.57 (2026-02-27) | 2.4.65 (2026-11-11), though the `latest` tag still says 2.4.57 | 8 |
| ai | backend | 7.0.22 (2026-07-10) | 7.1.21 (2026-12-27) | 179 |
| @openrouter/ai-sdk-provider | backend | 3.0.0 (2026-07-06) | 3.1.0 (2026-09-19) | 1 |
| braintrust | backend | 3.27.0 (2026-08-04) | 4.4.0 (2026-12-21) | 24 |
| next, eslint-config-next | apps/v2 | 16.3.0 (2026-08-03) | 16.5.3 (2026-12-17) | 19 |
| react, react-dom | apps/v2 | 19.2.4 | 19.3.1 (2026-10-14) | not counted |
| react, react-dom | apps/console | 19.2.7 (2026-06-01) | 19.3.1 (2026-10-14) | 4 |
| autumn-js | backend, apps/v2 | 0.1.85 (2026-03-10) | 1.6.196 (2026-12-26) | 467 |
| @useautumn/convex | backend | 0.0.23 (2025-12-30) | 0.0.23 | 0 |
| zod | backend, connectors | 4.3.6 (2026-01-22) | 4.6.7 (2026-10-12) | 17 |
| @tiptap/* | apps/v2 | 3.27.3 (2026-07-07) | 3.35.3 (2026-12-18) | 28 |
| mermaid | apps/v2 | 11.16.0 (2026-06-25) | 13.0.0 (2026-12-16) | 11 |
| eslint | apps/v2 | 9.39.5 (2026-07-10) | 10.17.0 (2026-12-11) | 25 |

## Convex: already current

The last upgrade attempt, `origin/fes/convex-1-52` (commit 55a8238), is on main through commit 594446e. All three workspaces pin exactly 1.52.0. Six of the files it changed were compared and are identical in this tree: both deploy scripts, both adjusted tests, and the backend and console manifests.

What it leaves open:

- `convex/_generated` was not regenerated, because codegen needs a deployment (55a8238 commit message).
- Deploys pass `--skip-large-indexes-check`, so nothing stops an unstaged index change on a large table. The comment in `apps/v2/scripts/vercel-build.sh` says such changes must be staged by hand.
- `docs/fes/convex-standard.md` still says Convex is on 1.45.0 and lists this upgrade as future work.

## Clerk

- 34 files in apps/v2 and 5 in apps/console import a Clerk package.
- npm's deprecation notice for @clerk/clerk-react points to the [Core 3 upgrade guide](https://clerk.com/docs/guides/development/upgrading/upgrade-guides/core-3) (notice read 2026-12-27, guide not read). The move touches `main.tsx`, `app.tsx`, `pages/sign-in.tsx`, `components/user-menu.tsx` and `lib/analytics.tsx` under `apps/console/src`.
- In apps/v2 the calls to test by hand are the custom flows: `components/auth/sign-in-panel.tsx`, `components/auth/sign-up-panel.tsx`, `app/sso-callback/page.tsx` and `app/try/accept/page.tsx`.
- `apps/v2/components/auth/auth-strategies.ts` reads `__internal_environment` from the Clerk object to decide whether to show the Google button. That is an internal field, so any Clerk upgrade can change it without a type error.

## AI SDK

- 29 backend files import `ai` and 5 refer to the OpenRouter provider. The turn engine is `packages/backend/convex/inference/stream.ts`.
- `packages/backend/convex/braintrust.ts` imports the whole `ai` namespace, so test `ai` and `braintrust` together.
- `ai` published six 7.1 releases between 2026-12-20 and 2026-12-27. Pick one that has been out for a while, not the newest.

## Next and React

- The calls to check are `proxy.ts` (wraps `clerkMiddleware`), five route handlers under `app/`, and one `next/image` use in `components/pricing/plan-mark.tsx`. `next.config.ts` sets only `experimental.turbopackFileSystemCacheForDev`, `env` and `allowedDevOrigins`.
- The range includes published security fixes, which is why Next goes first. Exposure notes are kept with the Captain, not in this public file.

## Others that matter

- **autumn-js:** 17 backend files and 18 web files import it. @useautumn/convex 0.0.23 is the newest release and declares a peer range of `autumn-js ^0.1.24` (`bun.lock`), so moving to 1.x means replacing that component too.
- **eslint 9:** npm marks 9.39.5 as no longer supported (notice read 2026-12-27).

## What was run

- **CI steps on the unchanged tree** (e0aac3d, Bun 1.4.5): typegen, all three typechecks, the web tests, the backend `bun test` step and the connector tests passed. Both backend vitest steps were killed before finishing (exit 143, cause not found), so they have no baseline.
- **Install only, in scratch copies:** next 16.5.3; next 16.5.3 with react 19.3.1; and @clerk/nextjs 7.15.3 with @clerk/react 6.22.4 and @clerk/ui 1.48.0. All three resolved and installed. Nothing else was run on them.

## Recommended order (provisional)

This order rests on version data and our call sites, not on changelogs. Manifests and `bun.lock` belong to slug ci, so each step goes through that thread as its own PR.

1. next and eslint-config-next to 16.5.3, with React unchanged.
2. A lockfile refresh inside the ranges we already declare.
3. @clerk/nextjs, then the console's move to @clerk/react.
4. `ai` with @openrouter/ai-sdk-provider, then braintrust.
5. React 19.3, then autumn-js, mermaid and eslint, one at a time.

## Pick

Upgrade Next first.
