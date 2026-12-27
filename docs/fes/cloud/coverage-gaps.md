# Test coverage gaps (C25)

**Partial.** Measured on 2026-12-27 at `e0aac3d`. No tests are written yet. This file holds the measurement and the ranking, so the next slice can start from it.

## Where things stand

| Area | Files | Executable lines | Not run by any test | Line coverage |
|---|---|---|---|---|
| Backend, all of `packages/backend/convex` | 218 | 13,354 | 4,408 | 67.0% |
| `membership/` | 11 | 523 | 25 | 95.2% |
| `procurement.ts` and `procurement/` | 8 | 348 | 22 | 93.7% |
| `serviceRequests/` | 3 | 153 | 1 | 99.3% |

The three modules this item puts first are already well covered by line. The large gaps are elsewhere: the chat pipeline, models, threads, admin, compaction, and the integration, skill and memory stores.

## Lines no test runs in the three modules

Paths are under `packages/backend/convex/`.

| File | Uncovered | Lines |
|---|---|---|
| `membership/guard.ts` | 16 of 171 | 416-419, 445, 473, 525-527, 533-534, 537, 546-547, 600, 667 |
| `procurement/zincSandbox.ts` | 13 of 113 | 85, 107, 126, 129, 133, 143, 157, 177, 183, 198-199, 215, 227 |
| `procurement/catalog.ts` | 7 of 22 | 54-57, 75-76, 78 |
| `membership/members.ts` | 4 of 57 | 87, 91, 94-95 |
| `membership/invites.ts` | 3 of 86 | 69, 165, 223 |
| `membership/access.ts` | 1 of 86 | 304 |
| `membership/admin.ts` | 1 of 26 | 89 |
| `procurement.ts` | 1 of 109 | 118 |
| `procurement/productUrl.ts` | 1 of 53 | 139 |
| `serviceRequests/requests.ts` | 1 of 107 | 150 |

What some of those lines do:

- `guard.ts` 416-419 and 445: a platform admin whose first call is an action gets their seat created.
- `guard.ts` 600: the HTTP gate passes on an error that is not a membership refusal.
- `access.ts` 304: approving a request that has no user id creates an invite link instead of a seat.
- `catalog.ts` 54-57: `searchCatalog` never runs in a test.
- `guard.ts` 525-547: `requireAccess` and `requireUserId` have no caller in `packages/` or `apps/`. Several modules define their own local `requireUserId`. These two are candidates for cleanup, not for tests.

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

For the three priority features, coverage of the files a test loads is 68.3% in `components/orders`, 67.4% in `components/requests` and 74.7% in `components/team`. No test loads `components/team/invite-accept.tsx` or `components/team/team-view.tsx`.

## How it was measured

Backend numbers merge the three test runs CI does. A line counts as covered when any of them runs it.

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

Line coverage says a line ran. It does not say a test checks the result. The two tests that call Zinc's own test mode are opt-in and were skipped.

## Next

1. Membership tests, then procurement, then service requests, one small PR each.
2. A mutation pass over the three modules, to find lines that run but that no test checks.
3. The backend files above, after checking which ones FES AI still uses. A test beside a top-level backend file also needs one more `include` entry in `packages/backend/vitest.config.ts`; that request is with the CI thread.
4. Web app logic files with no test.
