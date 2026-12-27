# Test coverage gaps (C25)

Measured on 2026-12-27, on `ff25428e` plus the chat tests added with this update. It counts every test CI runs except the browser tests.

## The four modules finished first

Paths are under `packages/backend/convex/`. "Was" is `e0aac3d`, before this work.

| Module | Lines no test runs | Branches no test takes |
|---|---|---|
| `membership/` | 7 of 952 (was 25 of 523) | 29 of 716 (was 70 of 420) |
| `procurement.ts`, `procurement/` | 1 of 382 (was 22 of 348) | 6 of 396 (was 67 of 364) |
| `serviceRequests/` | 0 of 162 (was 1 of 153) | 0 of 164 (was 5 of 158) |
| `sharing/`, `shareLinks.ts` | 0 of 172 (was 2 of 150) | 3 of 149 (was 14 of 138) |

The lines still open:

- `membership/guard.ts` 603-615 and 748 are `requireAccess` and `actionGeneric`. Nothing calls them, so a test would protect nothing.
- `procurement/zincSandbox.ts` 199 passes on an unexpected fault while looking up an earlier order.

## Chats

`threads.ts` and `inference.ts` hold most of what people do with a chat. Their tests are in `convex/chat/`.

| File | Lines no test runs | At `013a47a9`, the last time this was measured |
|---|---|---|
| `threads.ts` | 24 of 460 | 53 of 493 |
| `inference.ts` | 5 of 587 | 66 of 586 |

The lines still open:

- `threads.ts` 41-90 make up a name for a chat that has none. New chats always have one.
- `threads.ts` 178 and 191 run only when a new share link matches an old one.
- `threads.ts` 520 refuses an empty chat name.
- `threads.ts` 615-616 are `setModel`, which nothing calls.
- `inference.ts` 142 stops a reply whose chat is gone, 413 tells the model which live data a page reads, 514 passes on tool results that no question follows, 858 saves a token count, and 1593 adds a card for a picture that has none.

## Biggest gaps in the rest of the backend

| File | Lines not run | Line coverage |
|---|---|---|
| `models.ts` | 118 | 47.3% |
| `inference/stream.ts` | 112 | 86.6% |
| `admin.ts` | 70 | 57.1% |
| `supermemoryManage.ts` | 68 | 15.0% |
| `inference/chartBinding.ts` | 61 | 44.5% |
| `storeCategorize.ts` | 57 | 9.5% |
| `compaction.ts` | 52 | 73.9% |
| `artifactBackfill.ts` | 41 | 10.9% |
| `inference/mcp.ts` | 38 | 87.3% |
| `supermemorySearch.ts` | 37 | 5.1% |
| `usageLedger.ts` | 36 | 57.6% |
| `inference/billing.ts` | 36 | 72.3% |
| `userMemory.ts` | 35 | 52.7% |
| `supermemory.ts` | 32 | 49.2% |
| `inference/image.ts` | 29 | 80.0% |

All of `convex/` together: 14,839 executable lines, 88.8% run by a test.

This is ranked by line count only. Nobody has checked yet which of these files FES AI still uses.

## Web app

A test loads 445 of the 618 source files in `apps/v2`. The browser tests in `apps/v2/e2e` aren't counted.

| Folder | Files | Files no test loads |
|---|---|---|
| `components/settings` | 47 | 29 |
| `lib` (top level) | 166 | 18 |
| `components/thread` | 101 | 15 |
| `components/` (top level) | 61 | 13 |
| `components/integrations` | 17 | 13 |
| `app/(shell)` | 11 | 11 |
| `components/marketing` | 12 | 10 |
| `app/` (top level) | 8 | 8 |
| `components/locked` | 7 | 7 |

Among the files a test loads, line coverage is 70.1% in `components/orders`, 75.2% in `components/requests` and 82.1% in `components/team`. No test loads `components/team/team-view.tsx`.

The largest logic files in `lib` that no test loads are `user-memory.ts`, `thread-transcript.ts` and `accent.ts`.

## How it was measured

Backend numbers merge the test runs CI does. A line or branch counts as covered when any of them runs it. Bun reports lines but not branches, so the bun tests run a second time under Vitest for the branch numbers. 38 of those 90 files need Bun and fail there, so the real branch figures are better than shown.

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

Line coverage says a line ran, not that a test checks the result. So in the four modules, in `threads.ts` and in the part of `inference.ts` that gathers what a reply is given, the source was also changed one small piece at a time to see which changes no test notices. Each new test is shown to fail when the code it covers is broken. The two tests that call Zinc's own test mode are opt-in and were skipped.

## Next

1. The other backend files above, after checking which ones FES AI still uses. A test can sit beside any file under `convex/`.
2. Web app logic files with no test.
