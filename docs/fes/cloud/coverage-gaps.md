# Test coverage gaps (C25)

Measured on 2026-12-27 at `e0aac3d`, over every test CI runs. The first table is updated as each slice lands.

## The four modules to finish first

Paths are under `packages/backend/convex/`.

| Module | Lines no test runs | Branches no test takes |
|---|---|---|
| `membership/` | 9 of 523 (was 25) | 26 of 420 (was 70) |
| `procurement.ts`, `procurement/` | 22 of 348 | 67 of 364 |
| `serviceRequests/` | 1 of 153 | 5 of 158 |
| `sharing/`, `shareLinks.ts` | 2 of 150 | 14 of 138 |

The nine lines left in `membership/` are `requireAccess`, `requireUserId` and `actionGeneric` in `guard.ts`. No module calls them today, so a test would protect nothing.

Lines still open:

| File | Lines |
|---|---|
| `procurement/zincSandbox.ts` | 85, 107, 126, 129, 133, 143, 157, 177, 183, 198-199, 215, 227 |
| `procurement/catalog.ts` | 54-57, 75-76, 78 |
| `procurement.ts` | 118 |
| `procurement/productUrl.ts` | 139 |
| `serviceRequests/requests.ts` | 150 |
| `shareLinks.ts` | 10, 15 |

## Biggest gaps in the rest of the backend

| File | Lines not run | Line coverage |
|---|---|---|
| `inference/stream.ts` | 383 | 52.5% |
| `inference.ts` | 314 | 43.2% |
| `models.ts` | 178 | 20.5% |
| `threads.ts` | 144 | 69.9% |
| `admin.ts` | 130 | 20.2% |
| `compaction.ts` | 114 | 36.3% |
| `integrationStore.ts` | 93 | 20.5% |
| `inference/openMeteo.ts` | 80 | 11.1% |
| `skillStore.ts` | 75 | 15.7% |
| `memory.ts` | 73 | 14.1% |
| `supermemoryManage.ts` | 71 | 9.0% |
| `inference/reactArtifact.ts` | 68 | 10.5% |
| `integrations.ts` | 66 | 63.3% |
| `userMemory.ts` | 66 | 10.8% |
| `inference/mcp.ts` | 66 | 79.2% |

All of `convex/` together: 13,354 executable lines, 67.0% run by a test.

This is ranked by line count only. Nobody has checked yet which of these files FES AI still uses.

## Web app

A test loads 293 of the 565 source files in `apps/v2`.

| Folder | Files | Files no test loads |
|---|---|---|
| `components/` (top level) | 59 | 47 |
| `components/settings` | 49 | 44 |
| `lib` | 138 | 43 |
| `components/slots` | 12 | 12 |
| `app/(shell)` | 11 | 11 |
| `components/marketing` | 12 | 11 |
| `components/thread` | 90 | 11 |
| `components/integrations` | 11 | 7 |
| `components/locked` | 7 | 7 |

Among the files a test loads, line coverage is 68.3% in `components/orders`, 67.4% in `components/requests` and 74.7% in `components/team`. No test loads `components/team/invite-accept.tsx` or `components/team/team-view.tsx`.

## How it was measured

Backend numbers merge the three test runs CI does. A line counts as covered when any of them runs it. Branch numbers leave out the few bun tests that only run under Bun, so the real figures are slightly better.

```sh
cd packages/backend
bun add -d --no-save @vitest/coverage-v8@5.0.1   # leaves package.json and bun.lock alone
COV="--coverage.enabled --coverage.provider=v8 --coverage.include=convex/**/*.ts --coverage.exclude=convex/_generated/** --coverage.exclude=**/*.test.ts --coverage.reporter=lcovonly"
set -f   # keep the shell from expanding the globs in COV
bunx vitest run $COV --coverage.reportsDirectory=/tmp/cov/public
FES_ACCESS_MODE=invite_only bunx vitest run convex/membership convex/procurement convex/serviceRequests $COV --coverage.reportsDirectory=/tmp/cov/invite
bun test tests convex/lockedPolicy.test.ts --coverage --coverage-reporter=lcov --coverage-dir=/tmp/cov/bun
```

Web numbers come from `bun test --coverage` in `apps/v2`. Bun reports only the files a test loads.

Line coverage says a line ran, not that a test checks the result. So each new test here is also shown to fail when the code it covers is broken. The two tests that call Zinc's own test mode are opt-in and were skipped.

## Next

1. Orders and service requests, then sharing, one small PR each.
2. Lines that run but that no test checks, found by changing the source and seeing which tests notice.
3. The backend files above, after checking which ones FES AI still uses. A test beside a top-level backend file also needs one more `include` entry in `packages/backend/vitest.config.ts`.
4. Web app logic files with no test.
