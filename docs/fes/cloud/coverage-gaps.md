# Test coverage gaps (C25)

Measured on 2026-12-27, on `21332c25` plus the membership tests added with this update. It counts every test CI runs except the browser tests.

## The four modules finished first

Paths are under `packages/backend/convex/`. "Was" is `e0aac3d`, before this work.

| Module | Lines no test runs | Branches no test takes |
|---|---|---|
| `membership/` | 7 of 893 (was 25 of 523) | 29 of 681 (was 70 of 420) |
| `procurement.ts`, `procurement/` | 1 of 382 (was 22 of 348) | 6 of 396 (was 67 of 364) |
| `serviceRequests/` | 0 of 162 (was 1 of 153) | 0 of 166 (was 5 of 158) |
| `sharing/`, `shareLinks.ts` | 0 of 172 (was 2 of 150) | 3 of 149 (was 14 of 138) |

The lines still open:

- `membership/guard.ts` 559-571 and 704 are `requireAccess` and `actionGeneric`. Nothing calls them, so a test would protect nothing.
- `procurement/zincSandbox.ts` 199 passes on an unexpected fault while looking up an earlier order.

## Biggest gaps in the rest of the backend

| File | Lines not run | Line coverage |
|---|---|---|
| `inference/stream.ts` | 214 | 73.9% |
| `models.ts` | 118 | 47.3% |
| `inference.ts` | 73 | 87.5% |
| `supermemoryManage.ts` | 71 | 9.0% |
| `admin.ts` | 70 | 57.1% |
| `inference/reactArtifact.ts` | 65 | 14.5% |
| `inference/chartBinding.ts` | 61 | 44.5% |
| `storeCategorize.ts` | 57 | 9.5% |
| `compaction.ts` | 56 | 71.3% |
| `threads.ts` | 53 | 89.2% |
| `inference/mcp.ts` | 49 | 83.4% |
| `composio.ts` | 48 | 69.8% |
| `suggestions/generate.ts` | 46 | 23.3% |
| `userMemory.ts` | 43 | 41.9% |
| `transcription.ts` | 42 | 19.2% |

All of `convex/` together: 14,695 executable lines, 83.9% run by a test.

This is ranked by line count only. Apart from `threads.ts` and `inference.ts`, nobody has checked yet which of these files FES AI still uses.

## Web app

A test loads 420 of the 594 source files in `apps/v2`. The browser tests in `apps/v2/e2e` aren't counted.

| Folder | Files | Files no test loads |
|---|---|---|
| `components/settings` | 51 | 33 |
| `lib` (top level) | 154 | 22 |
| `components/` (top level) | 61 | 14 |
| `app/(shell)` | 11 | 11 |
| `components/marketing` | 12 | 10 |
| `components/thread` | 99 | 10 |
| `app/` (top level) | 8 | 8 |
| `components/integrations` | 11 | 7 |
| `components/locked` | 7 | 7 |

Among the files a test loads, line coverage is 70.3% in `components/orders`, 74.9% in `components/requests` and 80.5% in `components/team`. No test loads `components/team/team-view.tsx`.

The largest logic files in `lib` that no test loads are `message-queue.ts`, `user-memory.ts` and `thread-transcript.ts`.

## How it was measured

Backend numbers merge the test runs CI does. A line or branch counts as covered when any of them runs it. Bun reports lines but not branches, so the bun tests run a second time under Vitest for the branch numbers. 36 of those 82 files need Bun and fail there, so the real branch figures are better than shown.

```sh
cd packages/backend
bun add -d --no-save @vitest/coverage-v8@5.0.1   # leaves package.json and bun.lock alone
COV="--coverage.enabled --coverage.provider=v8 --coverage.include=convex/**/*.ts --coverage.exclude=convex/_generated/** --coverage.exclude=**/*.test.ts --coverage.reporter=lcovonly --coverage.reporter=json"
set -f   # keep the shell from expanding the globs in COV
bunx vitest run $COV --coverage.reportsDirectory=/tmp/cov/public
FES_ACCESS_MODE=invite_only bunx vitest run convex/membership convex/procurement convex/serviceRequests $COV --coverage.reportsDirectory=/tmp/cov/invite
bun test tests convex/lockedPolicy.test.ts --coverage --coverage-reporter=lcov --coverage-dir=/tmp/cov/bun

cat > /tmp/buntests.config.mjs <<'CONFIG'
export default {
  resolve: { alias: { "bun:test": "vitest" } },
  test: { environment: "node", include: ["tests/**/*.test.ts", "convex/lockedPolicy.test.ts"] },
};
CONFIG
bunx vitest run --config /tmp/buntests.config.mjs --root . $COV --coverage.reportOnFailure --coverage.reportsDirectory=/tmp/cov/buntests
```

Web numbers come from `bun test --coverage` in `apps/v2`. Bun reports only the files a test loads.

Line coverage says a line ran, not that a test checks the result. So in the four modules above the source was also changed one small piece at a time to see which changes no test notices, and each new test is shown to fail when the code it covers is broken. The two tests that call Zinc's own test mode are opt-in and were skipped.

## Next

1. The parts of `threads.ts` and `inference.ts` that FES AI uses.
2. The other backend files above, after checking which ones FES AI still uses. A test can sit beside any file under `convex/`.
3. Web app logic files with no test.
