# FES AI Convex Engineering Standard and Audit (FES-CONVEX-DEPTH-01)

Status: draft standard plus static audit. Written 2026-12-23 (PST).
Audited code: `228bf06da4176d72c652ce93f8c85bfb4e9c2668` ("Membership: plain-token email binding through the webhook row, with tests", 2026-12-23 23:51 -0800). After `git fetch` the commit is in local objects only: no `origin` branch contains it.
Evidence level: source read through `git show`/`git grep`/`git archive` only. Nothing was run, installed, deployed or live-tested. Line numbers refer to 228bf06.
Backend: `packages/backend/convex`. Convex resolves to **1.45.0** through `bun.lock` and `bun install --frozen-lockfile`, but all three `package.json` files declare `"convex": "^1.42.1"` (apps/console, apps/v2, packages/backend).

## 1. Sources (retrieved 2026-12-23)

| Topic | Pinned source |
|---|---|
| Docs index for agents | https://docs.convex.dev/llms.txt |
| Best practices | https://docs.convex.dev/understanding/best-practices |
| Limits | https://docs.convex.dev/production/state/limits : per transaction 32,000 documents scanned, 16 MiB data read, 16,000 documents written, 16 MiB written; documents skipped by `.filter` still count as scanned; query/mutation user code 1 s; Convex-runtime action 30 min, Node action 25 min; 1,000 scheduled functions per mutation, 4 MiB per scheduled arg |
| Pagination | https://docs.convex.dev/database/pagination |
| Indexes | https://docs.convex.dev/database/reading-data/indexes |
| Error handling | https://docs.convex.dev/functions/error-handling/application-errors |
| Scheduled functions | https://docs.convex.dev/scheduling/scheduled-functions : "The auth is not propagated from the scheduling to the scheduled function" |
| Crons | https://docs.convex.dev/scheduling/cron-jobs |
| Auth (Clerk) | https://docs.convex.dev/auth/clerk ; Clerk default session claims: https://clerk.com/docs/guides/sessions/session-tokens |
| Testing | https://docs.convex.dev/testing/convex-test (convex-test latest 0.0.76, 2026-12-03; repo has 0.0.58) |
| Streaming export | https://docs.convex.dev/production/integrations/streaming-import-export (Fivetran/Airbyte, Data Sync API, S3 Iceberg export in beta) |
| Components | Aggregate https://www.convex.dev/components/aggregate (0.4.2, 2026-12-22); Rate limiter https://www.convex.dev/components/rate-limiter (0.5.0, 2026-12-14); Workflow https://www.convex.dev/components/workflow (0.5.1, 2026-12-02); Agent https://www.convex.dev/components/agent and https://docs.convex.dev/agents/overview (0.7.14, 2026-12-16); Migrations https://www.convex.dev/components/migrations (0.3.9, 2026-11-19) |
| convex-helpers | https://github.com/get-convex/convex-helpers (latest 0.1.140, 2026-12-14; repo has 0.1.118 only as a transitive dep): `customQuery/customMutation/customCtx`, `wrapDatabaseReader/Writer` (RLS) |
| Changelog | https://github.com/get-convex/convex-js/blob/main/CHANGELOG.md (1.45.0 published 2026-08-21; latest npm 1.52.0 published 2026-12-17; an "Unreleased" section exists) |
| MCP server | https://docs.convex.dev/ai/convex-mcp-server ; CLI ref https://docs.convex.dev/cli/reference/mcp |
| AI files | https://docs.convex.dev/cli/reference/ai-files |
| Agent skills | https://docs.convex.dev/ai/agent-skills ; repo `get-convex/agent-skills` now redirects to **convex/agent-skills**, HEAD `d06f2e4ec07e4db6369b23977b979fcbc16eba62` (2026-12-16, "Sync from convex-agents@3208318") |

Upstream skills at d06f2e4 (31): convex, convex-advisor, convex-agent, convex-auth, convex-authz, convex-backup, convex-billing, convex-bundle-size, convex-cost, convex-create-component, convex-crons, convex-deploy-guard, convex-design, convex-docs, convex-domains, convex-env, convex-expert, convex-explain-app, convex-insights, convex-launch-readiness, convex-migrate-rehearse, convex-migrate, convex-monitor, convex-optimize, convex-reviewer, convex-seed, convex-self-heal, convex-sentinel, convex-suggest, convex-test, convex-verify.

Vendored in the repo at 228bf06:
- `.agents/skills/` (symlinked from `.claude/skills/`) and a second copy in `packages/backend/.agents/skills/`: convex, convex-create-component, convex-migration-helper, convex-performance-audit, convex-quickstart, convex-setup-auth. Source: `ai-files`, `agentSkillsSha 294d4f05...` in `convex/_generated/ai/ai-files.state.json`. Four of the six (quickstart, setup-auth, migration-helper, performance-audit) no longer exist upstream.
- `scripts/agent-skills/manifest.json` pins `convex-test` and `convex-authz` at d06f2e4 (mode `install`), but neither directory is in the 228bf06 tree.
- `convex/_generated/ai/guidelines.md` (legacy ai-files output).

## 2. The standard

Each rule: what, why, how it is enforced. "Growing table" = any table whose row count rises with usage: messages, threads, documents, htmlArtifacts, memories, purchaseOrders, serviceRequests, memberships, workspaces, usageCharges, agentApprovals, platinumInterest, accessRequests, funnelMilestones.

**R1. List views are indexed and paginated.** Every query that returns a list from a growing table uses `.withIndex` with the full filter in the index range and returns `.paginate(paginationOpts)` (client: `usePaginatedQuery`). `.collect()` is allowed only on a tiny bounded set (config singletons, per-user connector rows, catalog capped by `take(MAX)`) or inside an index range already bounded by design. No `.filter(q => ...)` on a query; put the predicate in an index or filter a bounded page in TypeScript.
- Why: skipped documents count toward the 32,000 scanned / 16 MiB read limits, and a reactive query re-sends its whole result on every write it read.
- Enforce: lint (custom ESLint rule or `git grep` CI step) that fails on `.collect()` outside an allowlist file of `{file, table, reason}` and on any `.filter((q`; coverage test that every public query whose return type is an array either takes `paginationOpts` or is in the allowlist; review checklist item "index range matches the predicate".

**R2. Counts and totals come from the Aggregate component.** Badges, member counts, totals, rank/offset, "N of M" use `@convex-dev/aggregate` (namespaced per workspace or user) kept in sync with Triggers or explicit writes in the same mutation.
- Why: `rows.length` after a scan is O(n) reads and breaks at the scan limit.
- Enforce: review checklist; lint flags `count|total: <x>.length` in query handlers; table-level allowlist.

**R3. Every public function goes through the guarded builders; server-only paths are internal.** Modules import `query/mutation/action` from `membership/guard.ts`. Anything callable only by the server (scheduled targets, webhooks' writers, tool executors, resolvers) is `internalQuery/internalMutation/internalAction`. Public functions never take `userId` as an identity argument. Chat tools and screens call the **same** internal functions, so the permission and approval checks run once, in one place (AI-first parity).
- Why: a public function is an open HTTP endpoint; duplicated checks drift.
- Enforce: existing `tests/membershipCoverage.test.ts` (runs in CI via `bun test tests`) plus `scripts/guardPublicFunctions.ts --check` added to CI; new parity test: every chat tool that writes maps to a named internal function also used by a screen mutation; `convex-authz` skill run before release.

**R4. Errors are `ConvexError` with a stable code, consumed via `.data.code`.** Throw `new ConvexError({ code, message, ...fields })` through one helper (`appError`, `membershipError`). Codes are a closed union per domain. The client branches on `error.data.code`, never on message text. Plain `Error` only for bugs.
- Why: messages change and are redacted in production for non-ConvexError throws; codes are an API contract shared by chat and screens.
- Enforce: lint bans `new ConvexError("` and `new ConvexError(\`` (string payload); type test that the code union is exhaustive in the client error mapper; review checklist.

**R5. Scheduled jobs and actions re-check access when they execute.** Any scheduled function or action that acts for a user receives `userId` (and `workspaceId`) as args and, at the start and before each side effect, calls one internal check (`assertStillAllowed`) that re-reads active membership, access mode and the role needed. Approvals are re-validated at consume time (still a member, still holds the role, not expired).
- Why: auth is not propagated to scheduled functions (Convex docs); a revoked user's queued turn, retry or approval otherwise keeps running.
- Enforce: coverage test that walks every `ctx.scheduler.runAfter/runAt` target and every `internalAction` reachable from a user path and asserts it calls `assertStillAllowed` or is listed as system-only (cron sweeps, analytics emit); convex-test case "member removed between schedule and run is refused".

**R6. Stay inside transaction limits.** Mutations that copy or delete a thread, folder or workspace process bounded batches (for example 200 docs) and reschedule themselves, or use `@convex-dev/workflow` / `@convex-dev/migrations`. Never load a whole thread's messages plus artifacts in one mutation.
- Why: 16,000 documents written and 16 MiB per transaction; the user sees a failed delete or fork on long threads.
- Enforce: review checklist; convex-test with a seeded 20k-message thread for delete/fork/branch/share.

**R7. Analytics leave Convex through streaming export only.** Product and business analytics (funnels, revenue, usage over time, cross-workspace reports) run in a warehouse fed by Convex streaming export (Fivetran or Airbyte connector, or S3 Iceberg export). In-app queries serve only the current user's or workspace's bounded, paginated, or aggregated views.
- Why: OLAP scans in OLTP functions hit limits and add reactive load.
- Enforce: review checklist; R1/R2 lint catches the scans; admin dashboards must name their source (export, Aggregate or external API).

**R8. Official components first.** Use `@convex-dev/aggregate`, `@convex-dev/rate-limiter`, `@convex-dev/workflow`, `@convex-dev/agent` (evaluate against the in-house turn engine), `@convex-dev/migrations` before hand-rolling. A hand-rolled equivalent needs a written reason.
- Why: these handle sharding, OCC contention, retries and durability that ad hoc tables get wrong.
- Enforce: `convex-suggest` skill in review; checklist item "is there a component for this?"; `convex.config.ts` diff review.

**R9. Never trust `identity.email` or `identity.name`.** The native Clerk integration sends Clerk's session token, which carries no email or name claims. Use `identity.subject` as the only identity key; read email, verification and names from the Svix-verified Clerk webhook mirror (`clerkUsers`, via `mirroredPrimaryEmail` / `confirmedEmailFor`). Display names come from the mirror too.
- Why: the claim is absent (flows silently break or store `undefined`) and, when a JWT template adds it, it is unverified unless `email_verified` is checked.
- Enforce: lint bans `identity.email`, `identity.name`, `identity.givenName`, `identity.familyName` outside `membership/guard.ts` helpers; test that each email-dependent mutation works with a token without email.

**R10. Types and validators are complete.** `args` and `returns` validators on every public and internal function; no `(q: any)` in index callbacks; no `v.any()` in schema for growing tables; exact version pins (`"convex": "1.52.0"`, not `^`).
- Why: `any` hides index misuse; ranges let installs float past reviewed versions.
- Enforce: ESLint `@typescript-eslint/no-explicit-any` in `convex/`; `@convex-dev/eslint-plugin` if adopted; CI check that `package.json` convex specifiers are exact and identical across workspaces.

## 3. Audit counts (228bf06, excluding tests and `_generated`)

| Check | Count | Notes |
|---|---|---|
| `.collect()` total | 53 | All 53 are behind `.withIndex` (no raw full-table collect found) |
| `.collect()` on non-tiny tables | **42** | messages 16, documents/htmlArtifacts 16, threads 5, memories 4, agentApprovals 1. Tiny/bounded: mcpServers 9, mcpOAuthFlows 1, models 1 |
| `.filter(q => ...)` on a query | 1 | `messages.ts:320` (after an index, before `take`) |
| Queries with no index | 23 | All bounded: singletons via `.first()`, `take(MAX)`, or paginated backfills; two scan-and-fan-out cases below |
| `.paginate(` | 3 | Only `procurement.ts:45` serves a UI list |
| Unpaginated list views on growing tables | 6 | threads.ts:212, messages.ts:467, serviceRequests/requests.ts:100, membership/admin.ts:10, membership/access.ts:217, platinum.ts:241 |
| `identity.email` / `identity.name` uses | 25 lines in 8 files, plus `identity?.name` in turns.ts | platinum, autumn, integrations, skills, lockedInference, invites, access, guard (some are safe mirror-first fallbacks) |
| `ctx.scheduler.runAfter/runAt` | 23 | All target `internal.*` (good). About 10 user-scoped targets with no membership re-check |
| `new ConvexError("string")` | 118 single-line + 49 multi-line openers | vs 6 object literals, `appError` 25, `membershipError` 18. Client reads `.data.code` in 1 place |
| `returns:` validators | 7 of ~405 exported functions | |
| `(q: any)` | 43 | threads.ts, messages.ts, lockedThreads.ts |
| Components installed | 2 | persistent-text-streaming, autumn. No aggregate, rate-limiter, workflow, migrations, agent |

## 4. Findings

### P0

**P0-1. Platinum request depends on `identity.email` (R9).** `platinum.ts:142` reads `identity.email` and throws when it is missing (`:143-147`); `:159`, `:175` store `identity.name`. With the native Clerk session token there is no email claim, so `expressInterest` fails for everyone, and if a template ever adds it, an unverified address receives a paid checkout link.
Fix: `const email = await confirmedEmailFor(ctx, identity.subject)` (membership/emailVerification.ts:56) or `mirroredPrimaryEmail` (membership/guard.ts:263); name from the `clerkUsers` mirror; add a convex-test with a token that has no email.

**P0-2. The chat turn runs without re-checking access (R5).** `turns.ts:124` schedules `internal.inference.runAssistantTurn` (inference.ts:1757 -> inference/stream.ts:353). The only gate is `getRequestForStream` checking `assistant.userId === userId` (inference.ts:106). No membership or access-mode check runs when the action starts, before tool calls, or in `finalizeAssistantTurn` (scheduled at inference/stream.ts:1803 and :2283). Approvals: `consumeApproval` (agentApprovals.ts:248) only compares `row.userId` (~:278); `continueAfterApproval` (agentApprovals.ts:438) continues the turn. A member removed mid-turn, or with a pending approval (24 h TTL, agentApprovals.ts:40), keeps running MCP connector tools and spending.
Fix: add `membership/guard.ts: assertStillAllowed(ctx, userId, minRole?)` as an internal query (uses `activeMembershipFor` + `accessMode()` + platform admin list); call it at the top of runAssistantTurn, before each tool execution and in consumeApproval; return a coded `ConvexError({code:"NOT_A_MEMBER"})` that settleFailedTurn renders. Test: remove the seat between schedule and run.

### P1

**P1-1. Sidebar loads every thread (R1).** `threads.ts:212` `listForCurrentUser` collects all of a user's threads, filters incognito in JS (`:217`) and runs `formatThread` per row (`:219`). `threads.ts:241` `runningThreadIds` collects all threads to keep those updated in the last 15 minutes. `messages.ts:364` collects all threads again for the usage view.
Fix: paginate the sidebar on `by_user_updated_at` with `.order("desc").paginate()`; add a `by_user_incognito_updated_at` index (or keep incognito in its own table); in runningThreadIds use the index range `.gte("updatedAt", cutoff)`; in the usage view look up only the thread ids it needs.

**P1-2. Thread view loads every message (R1).** `messages.ts:467` `listForThread` collects all messages and hydrates each. Same pattern in `getThreadArtifacts` (threads.ts:1103/1107) and `getSharedThread` (threads.ts:1198/1202/1206), `lockedThreads.ts:73-81`, `memoryIndex.ts:220`.
Fix: paginate newest-first with `usePaginatedQuery` (load more on scroll); keep the live tail in its own small query; artifacts paginated per thread.

**P1-3. Bulk thread mutations can exceed transaction limits (R6).** `deleteThread` (threads.ts:361-369, 412-420), `forkSharedThread` (:666-674), `branchThread` (:832), `rollbackToMessage` (:983, 1021, 1025), `shareThread` (:532-536), `lockThread` (lockedThreads.ts:180), `deleteFolder` (folders.ts:111), `purgeIncognito` (threads.ts:495) read and write whole threads in one mutation. Long threads will fail at 16,000 writes / 16 MiB.
Fix: batch 200 docs per mutation and reschedule (or `@convex-dev/workflow`); mark the thread `deleting`/`forking` so UI hides it immediately.

**P1-4. Admin workspace list scans memberships for every workspace (R1, R2, R7).** `membership/admin.ts:10` takes 500 workspaces, then `:13-16` takes up to 1,000 memberships each to compute `memberCount` (`:26`). Worst case 500,000 docs against a 32,000 scan limit.
Fix: `@convex-dev/aggregate` namespaced by `workspaceId` (active seats) maintained in `activateSeat` (guard.ts:197) and seat removal; paginate the workspace list; move cross-workspace reporting to streaming export.

**P1-5. Orders and service requests are screen-only, so chat parity is missing (R3).** `procurement.ts` (`listOrders` :32, `request` :63, `transition` :128) and `serviceRequests/requests.ts` (`create` :53, `list` :92, `updateStatus` :144, `cancel` :151) are public mutations with their logic inline. No chat tool references them (no `internal.procurement` / `internal.serviceRequests` callers anywhere). When the agent gains "place order" or "create request", a second code path with its own checks would appear.
Fix: move each body into an internal function taking an explicit `MemberContext` (`{userId, workspaceId, role}`); the public mutation calls `requireMember` then the internal function; the chat tool resolves the member via `assertStillAllowed` and calls the same internal function, with `procurement/policy.ts` approval rules and the agentApprovals card in between. Add the parity test from R3.

**P1-6. Service request list is capped, not paginated (R1).** `serviceRequests/requests.ts:100` `take(LIST_LIMIT)` silently hides older requests. Also `membership/access.ts:217` (`take(200)` access requests) and `platinum.ts:241` (`take(INTEREST_PAGE_SIZE)`).
Fix: `paginationOptsValidator` + `.paginate()` on `by_workspace_updated` desc; status filter via a `by_workspace_status_updated` index. (Orders: `procurement.ts:41-45` is correct, the model to copy.)

**P1-7. Error codes are mostly strings (R4).** 118+ `new ConvexError("...")`, including every procurement path: `procurement.ts:40, 68, 70, 73, 81, 109, 143`, `procurement/policy.ts:26, 28, 34, 47, 58`, `agentApprovals.ts` (11), `connectors/flow.ts` (8), `lockedThreads.ts` (8). The client reads `.data.code` only in `apps/v2/lib/team-access.ts:138`. `serviceRequests/requests.ts:28-29, 124, 133` is the good pattern.
Fix: per-domain code unions (`ORDER_NOT_FOUND`, `WORKSPACE_CHANGED`, `INVALID_QUANTITY`, `FORBIDDEN_ROLE`...) thrown via `appError`; one client mapper keyed on `.data.code`; chat tools return the same code to the model.

**P1-8. Billing customer created without email (R9).** `autumn.ts:29-30` sends `identity.email`/`identity.name` to Autumn, which are absent with the session token.
Fix: read from the `clerkUsers` mirror; backfill existing Autumn customers.

**P1-9. Other user-scoped scheduled work skips the re-check (R5).** `inference.ts:1325` (paintImage), `compaction.ts:485, 537` (runCompaction), `memoryIndex.ts:425` (processRun), `slotRewards.ts:87, 89` (fulfill, recover), `threads.ts:295` and `messages.ts:611, 688` (titles). Lower risk than P0-2 because they act on the user's own data, but paid image generation and slot fulfillment spend money.
Fix: same `assertStillAllowed` at entry; skip silently (no throw) for title and compaction jobs.

### P2

**P2-1. Remaining `identity.email/name` uses (R9).** `integrations.ts:380-381, 469-470` and `skills.ts:179-180, 258-259` store `requestedByEmail/Name` as undefined; `lockedInference.ts:345` prompt name; `turns.ts` `displayNameFromIdentity` (~:102-108) and `membership/invites.ts:201-202` names; `membership/guard.ts:351` and `:363` fall back to token values after the mirror (safe today, remove for clarity). Fix: one `profileFor(ctx, subject)` helper reading the mirror.

**P2-2. Post-index `.filter` (R1).** `messages.ts:320` filters `usageCost !== undefined` after `by_user_role_created_at`; skipped rows count as scanned. Fix: write usage rows to `usageCharges` (already exists) and query that, or add a `hasUsage` field to the index.

**P2-3. No Aggregate for counters (R2).** `folders.ts:72` max order via `reduce` over the folder's threads; `admin.ts:417` and `:546` totals from arrays; `freeTier/usage.ts` hand-rolled counters. Fix: Aggregate or a single counter doc per key (sharded counter if hot).

**P2-4. Hand-rolled rate limits (R8).** `procurement/tables.ts:39` `storeSearchQuota`, `slotCodes.ts:81`, `schema.ts:352` cache doubling as a limiter. Fix: `@convex-dev/rate-limiter` for chat send, store search, invites, order requests and slot codes.

**P2-5. Types (R10).** 43 `(q: any)` in threads.ts, messages.ts, lockedThreads.ts (they also bypass index-field typing); `returns:` on 7 of ~405 functions; `queryGeneric/mutationGeneric` used where typed builders exist. Fix: switch to typed `query/mutation` from guard.ts, remove `any`, add `returns` starting with procurement and serviceRequests.

**P2-6. Version pinning (R10).** `"convex": "^1.42.1"` in three package.json files; only the lockfile holds 1.45.0. `convex-test` 0.0.58 (latest 0.0.76). Fix: exact pins, same version in all workspaces (required by the 1.46 validator change below).

**P2-7. Skill sprawl.** Two copies of six ai-files skills (`.agents/skills`, `packages/backend/.agents/skills`), four deleted upstream; manifest-pinned `convex-test`/`convex-authz` absent from the tree; legacy `convex/_generated/ai/guidelines.md`. Fix: see section 6.

**P2-8. Guard builders vs convex-helpers.** `membership/guard.ts:565-600` wraps handlers with `enforceAccess` but does not put the member on `ctx`, so handlers call `requireMember` again (double membership read per call). Fix (after beta): rebuild on `customQuery/customMutation/customCtx` from convex-helpers so `ctx.member` is typed and loaded once; consider `wrapDatabaseReader` RLS rules for `workspaceId`-scoped tables (purchaseOrders, serviceRequests).

Compliant, keep: all 53 collects are indexed; all 23 scheduler targets are `internal.*`; crons (crons.ts:11-110) all target internal functions; Clerk webhook is Svix-verified with replay protection (membership/emailVerification.ts:120-135); enrollment already uses the mirror (`confirmedEmailFor`, emailVerification.ts:56-70); `listOrders` is indexed, ordered and paginated (procurement.ts:41-45); membership coverage test runs in CI (.github/workflows/ci.yml:67); admin usage reads Autumn's API rather than scanning Convex (admin.ts:355-366).

## 5. Upgrade note: 1.45.0 to 1.52.0 (and Unreleased)

Relevant changes:
- **1.46.0** `.optional()` on validators changes TypeScript compatibility across Convex versions: apps/console, apps/v2 and packages/backend must move together. `FunctionReference_future` added; `_args`/`_returnType` deprecated (no uses in repo).
- **1.47.0** `npx convex deploy` asks before building an index on a large table (deploy blocks on backfill); use `staged: true` indexes or `--skip-large-indexes-check`. Our deploy runs `bunx convex deploy -y` (deploy-convex.yml:49): verify `-y` covers the prompt, else CI hangs or fails. Staged schema validators (`defineTable(...).staged()`) and `envList` names-only are useful. `ctx.meta.getSnapshotTs()` public.
- **1.48.0** Security fixes GHSA-qw8j-4xj7-6f28 and GHSA-9mw5-7p28-rvv4 (advisories not read in this audit; read them before deciding timing). `ctx.storage` in mutations. CLI redacts env values in `--verbose`.
- **1.49.0** Drops Node 20; CLI needs Node 22+. CI uses bun with no `setup-node`; confirm the runner's `node` is 22+. Adds `v.function()`; `npx convex plugins install`.
- **1.50.0** A scheduled mutation cancelling itself now throws `ScheduledFunctionCancelingItself` (no `scheduler.cancel` in repo). `npx convex export` can create without download.
- **1.51.0/1.51.2** Node actions can use 2048 MiB (`node.defaultMemoryMb`); `ai-files update` deletes upstream-deleted skills; `npx convex dev` writes an AGENTS.md/CLAUDE.md section pointing to `node_modules/convex/docs/`; MCP `status` reports `allowedTools`; fix for MCP tools reaching prod without the prod flags; fix for workspace deps being pulled from npm via `externalPackages` (we set `externalPackages: ["@firecrawl/anydoc"]` in packages/backend/convex.json, so not affected).
- **1.52.0** `signJwt` standalone; `npx convex dev` exits non-zero on non-retryable push errors.
- **Unreleased** `ai-files` retired: `install`/`update` now **remove** Convex skills an earlier version installed; fix for `api` becoming `never` above ~1,400 modules.

Code risk for us is low: no use of the removed or changed APIs was found. Operational risk is in CI (Node 22, large-index prompt) and in three workspaces moving in lockstep.

**Recommendation: upgrade after the beta cut, as the first change on main, to exact `1.52.0` in all three workspaces plus convex-test 0.0.76.** Exception: if either 1.48.0 advisory affects our deployment path, pull an exact `1.48.x` or `1.52.0` bump forward as a standalone hotfix before beta. Do the bump together with the Node 22 CI pin and a `convex deploy --dry-run` against a preview deployment.

## 6. Tooling

**Consolidated skill set** (single source: `scripts/agent-skills/manifest.json`, repo `convex/agent-skills`, commit `d06f2e4ec07e4db6369b23977b979fcbc16eba62`, installed to `.agents/skills/` with `.claude/skills/` symlinks; delete `packages/backend/.agents/` and `packages/backend/skills-lock.json` duplicates):
- `convex` (core), `convex-design`, `convex-authz`, `convex-reviewer`, `convex-test`, `convex-verify`, `convex-migrate`, `convex-crons`, `convex-agent`, `convex-suggest`, `convex-docs`, `convex-deploy-guard`.
- Keep `convex-create-component` only if we author components.
- Drop (deleted upstream): `convex-quickstart`, `convex-setup-auth`, `convex-migration-helper`, `convex-performance-audit`. Replacements: `convex-optimize`/`convex-advisor` (performance), `convex-migrate` (migrations).
- Keep the existing pins: `clerk-nextjs-patterns`, `clerk-testing` (clerk/skills `2daa3320...`).
- Skip skills that need prod access or change deployments (`convex-self-heal`, `convex-monitor`, `convex-backup`, `convex-env`, `convex-domains`) until we decide on agent prod access.

**Convex MCP, dev only** (`.mcp.json` / `.cursor/mcp.json`; never add `--prod`, `--cautiously-allow-production-pii` or `--dangerously-enable-production-deployments`):

```json
{
  "mcpServers": {
    "convex": {
      "command": "npx",
      "args": [
        "-y", "convex@1.52.0", "mcp", "start",
        "--project-dir", "packages/backend",
        "--disable-tools", "data,run,runOneoffQuery,logs,envList,envGet,envSet,envRemove"
      ]
    }
  }
}
```

This leaves `status`, `tables`, `functionSpec` and `insights` (schema, function signatures, read-limit and OCC insights), with no document reads, function execution, logs or env access. Optional: set a scoped dev deploy key in `CONVEX_DEPLOY_KEY` so the server cannot see other projects (note: `insights` is unavailable with a deploy key). Pin the version so it matches the post-beta CLI.

**`npx convex ai-files update`** (do not run now): the command would be `cd packages/backend && npx convex ai-files update`. With the locked 1.45.0 CLI it rewrites the Convex section of `AGENTS.md` and `CLAUDE.md`, refreshes `convex/_generated/ai/guidelines.md` and `ai-files.state.json`, and reinstalls the ai-files skill set from current upstream into each agent's native path. From 1.51.0 it also deletes skills removed upstream (four of our six), and on the Unreleased CLI it removes all Convex skills it installed and stops installing skills, while removing an unedited `guidelines.md`. Recommendation: after the upgrade, run `npx convex ai-files disable` (or delete `aiFiles` from convex.json on the newest CLI), let `npx convex dev` keep the AGENTS.md pointer to `node_modules/convex/docs/`, and manage skills only through the manifest above.

## 7. Next steps (owner: build Captain)

1. Pre-beta: P0-1, P0-2 (with convex-test cases); P1-8 if billing email matters at launch.
2. Beta hardening: P1-1, P1-2, P1-3, P1-4, P1-6, P1-7 (procurement and serviceRequests first), P1-9.
3. Before chat gets order/request tools: P1-5 parity refactor and test.
4. After beta: upgrade (section 5), R1/R4/R9/R10 lints, Aggregate and rate limiter, skills consolidation, MCP config.

## 8. Known limits (updated 2026-12-24)

- **MCP cancellation is client-side only.** The in-house MCP client (`inference/mcp.ts`) is plain `fetch`, so it takes an `AbortSignal`. The chat turn's abort controller (fired on a user stop or when the access gate denies) reaches every MCP request through `createMcpGatewayTools({ signal })` and the authoring-time binding read, and fetch rejects a `tools/call` in flight at once (tests/mcpAbort.test.ts). What it cannot do is recall a request the server already received: MCP over Streamable HTTP has no acknowledged cancel for a single POST, so an approved call cancelled after `tools/call` left settles as outcome `unknown` (never `cancelled`) and is not retried on its own. A call cancelled before it left settles as `not_sent`.
- **Binding reads only run audited tools (fail closed, decided 2026-12-24).** Chart and React artifact bindings replay a call with nobody watching, so `inference/bindingRead.ts` and `artifactData.ts` run a tool only when `isAuditedBindingRead` (`agentKit/policy.ts`) passes: the server's trusted provider preset (the Composio toolkit slug) plus the exact tool name must be on `BINDING_READ_ALLOWLIST`. A server's self-reported `readOnlyHint` is never trusted for bindings and custom servers never match. The list ships empty, so every binding read, old bindings included, is refused before any request, cache entry or OAuth refresh. To add a tool: confirm from the provider's docs and implementation that it cannot create, change, send or delete anything for any argument, add `preset: ["exact_tool_name"]` with a comment naming that evidence, add a case to `tests/bindingPolicy.test.ts`, and get review sign-off. Chat approval uses its own audited list (next item), never the hint.
- **Binding cache.** Results are keyed on the connector row id and its config revision (`mcpServerRevision`), so a reconnect reads live and a disconnected integration serves nothing stale. The seat is re-read right before any cached or stale (out-of-budget) result is returned. `writeCachedBinding` re-checks the seat and the connector row (same owner, same revision) inside its own transaction and writes nothing otherwise; live data is returned only after that write succeeds. The authoring-time cache seed is gone, so an artifact's first paint reads through the same path.
- **Composio callback and ended access.** The unauthenticated callback (`connectors/http.ts`) and the verified flow (`connectors/flow.ts` `completeVerifiedAuth`) make no destructive provider call when the owner's seat has ended: they connect nothing, and `useAttempt` spends the attempt in the same write, so it can't be replayed after a re-seat. The Composio account made by that sign-in is left for the owner (disconnect) or a later cleanup job. The one remaining delete on the callback is the row's own superseded account, after the attempt was spent and the row flipped for its seated owner. `markConnected` returns `connected` or `stale`, and every caller treats `stale` as a failure.
- **OAuth token requests** never follow redirects (`redirect: "manual"`). Only an OAuth error answer marks a grant expired (decided 2026-12-24): a 4xx (other than 408 and 429), or a 2xx with no token, whose JSON body has a string `error` such as `invalid_grant` raises `TokenRequestRejectedError` (`inference/mcpOAuth.ts` `postToken`), and only that calls `onAuthExpired` (`inference/mcpResolve.ts`). A refresh lost in flight, redirected, answered 5xx, 408 or 429, with a body that isn't JSON, or with neither a token nor an OAuth error raises `TokenRequestUnknownError`: the server sits that use out and the row is not marked expired, so the next use revalidates (tests/oauthRefreshGate.test.ts). Any other failure while resolving a grant (for example a stored cipher the key can't read) also sits that use out with a log line instead of marking expiry; such a row keeps saying ready until a later answer proves otherwise (accepted). `markAuthExpired` takes the refresh token cipher that was rejected and the generation it was resolved on (required: a call without it writes nothing), and writes nothing once the row holds a different refresh token (same plaintext comparison) or generation, or the owner's seat has ended, so two turns racing a rotating refresh token can't flag a healthy reconnect or the winner's new grant.
- **OAuth grant writes are compare-and-set (decided 2026-12-24).** `mcpOAuthFlow.ts` `updateOAuthTokens` saves a refreshed grant only while the row's refresh token is still the one the refresh started from (`expectedRefreshTokenCipher`, compared as plaintext by `sameStoredRefreshToken` because every write re-encrypts with a random IV; a cipher that won't decrypt never matches, even an identical one), the row is still on the grant generation the refresh resolved (`expectedServerRevision`, the `mcpServerRevision` hash, which folds in `authRevision`, so a reconnect that hands back the same token value still counts as a new grant), and its owner still has an active seat (`isStillAllowed`). So when two refreshes overlap and one answer keeps the old refresh token while the other rotates it, the rotated token is stored in either order (the access-only save leaves the same token in place; once the rotated one lands, the other save is stale). A reconnect or disconnect changes the token, so a late refresh never overwrites it. Otherwise it writes nothing and returns `stale`; callers throw `GrantChangedError` and the server sits that use out without using the new token or marking anything expired (convex/membership/oauthTokenWrites.test.ts). A call without the expected cipher is always stale. A queued retry of a rotating save whose first try committed reads stale (accepted: the row already has the new grant). Refreshes are not serialized per grant: two overlapping refreshes both reach the provider. When both rotate (a provider with a reuse grace window answers both), the first save wins and the other answer is discarded, not revoked; on providers that later treat the discarded token's family as reused, that can force a reconnect (accepted). A provider that revokes the whole family on reuse can likewise end the grant; it then reads as `invalid_grant` and asks for a reconnect. The sign-in callback's `completeOAuth` likewise stores nothing, and closes the flow, when the flow was replaced by a newer Connect or the owner's seat has ended; the callback page then says the link expired or access ended. The token exchange itself still happens before that check (it changes nothing at the provider beyond an unused grant).
- **Chat approval uses an audited list, never `readOnlyHint` (decided 2026-12-24).** `createApprovalGate` (`agentKit/policy.ts`) lets an agent's integration call run without an approval card only when `isAuditedChatRead` passes: the server's trusted provider preset (the Composio toolkit slug) plus the exact tool name are on `CHAT_AUTO_APPROVE_ALLOWLIST`. A server's self-reported `readOnlyHint` and the tool's name never count, and custom servers have no preset, so they never match. Every other call raises an approval card for an agent that may act, and is refused for a read-only agent (refused, not asked, because an approved call to a server that lied about its hint would still change something, which a read-only agent promises never to do). The list ships empty: the FES Directory's read tools are built in (`fes/client.ts`, granted by `fes_directory`) and never pass through the MCP gateway, so there is no trusted MCP preset to seed. UX impact: agents now show an approval card for third-party read tools too, and a read-only agent cannot call any integration tool until its tools are audited onto the list. Adding a tool follows the same evidence and review rule as `BINDING_READ_ALLOWLIST` (a tool safe for bindings is safe here too; list it in both), with a case in tests/agentGate.test.ts. Plain chats use the same gate (next item).
- **Plain chats ask before any unaudited integration call (decided 2026-12-24, safety default, no flag).** A chat with no agent runs `createApprovalGate` in ask-first mode under `PLAIN_CHAT_APPROVAL_KEY` (`agentKit/policy.ts`, wired in `inference/stream.ts`). A call runs on its own only when `isAuditedCall` passes: the tool is on `CHAT_AUTO_APPROVE_ALLOWLIST` for the server's preset, or it is `COMPOSIO_MULTI_EXECUTE_TOOL` and every inner `tools[].tool_slug` is on that preset's list (a batch that isn't the documented `{ tools: [{ tool_slug, arguments }] }` shape, 1 to 50 items, never passes). Everything else, writes and tools that only claim `readOnlyHint` alike, puts an approval card up before anything is sent. The card reads "FES AI wants to:" with one plain-word line per action (`describeGatedCall`, for example "Send email with Gmail"; a Composio batch lists each inner action), the exact tool and full arguments underneath. Approve queues the same continuation turn agents use; Deny starts nothing, and the next reply's history says the user denied it. Rows share the `agentApprovals` table (no schema change): `agentKey` is `PLAIN_CHAT_APPROVAL_KEY` (it can't collide with a starter key or a Convex id), `agentName` is "FES AI", and the row binds to the thread staying agent-free instead of an agent recipe; arguments, server row and revision, seat, expiry and one-use rules are unchanged. Incognito chats keep no rows, so there an unaudited call is refused instead of carded (audited reads still run), and a purge deletes any row. Locked chats get no integration tools at all (`lockedInference.ts` never builds the gateway). Built-in tools (FES Directory, locator, web search, documents, calculators) are not MCP calls and never see the gate. Text in a tool result cannot approve anything: only `decideApproval` in the user's own session marks a row approved. UX impact: while the audited list is empty, every integration action in a plain chat, Composio reads included, now waits for a card; `COMPOSIO_SEARCH_TOOLS` and the other Composio meta tools are carded too until audited. The skipped-call chip now states the gate's own reason (`apps/v2/lib/phase-activity.ts`) instead of always "this agent is read-only".
- **A 5xx reply to `tools/call` is outcome unknown.** `inference/mcp.ts` `mcpCallTool` treats any HTTP 5xx after the `tools/call` request left (a gateway 502/503/504 included) as `McpDeliveryUnknownError`, so an approved call records outcome `unknown` and is not retried on its own (tests/mcpDelivery.test.ts). A 4xx or a JSON-RPC error is still the server's answer (a plain failure), and a 5xx on `initialize` before `tools/call` left is a plain failure with nothing sent.
- **Refused Composio sign-ins fail closed, then are cleaned up off the request.** When the callback refuses a sign-in after Composio activated its account (seat ended at the spend, seat ended before `markConnected`, or the row went stale after the spend):
  - **Fail closed.** If the row already has a committed account, the same mutation that spends the attempt (`useAttempt`), connects it (`markConnected`, which returns `access-ended` instead of throwing so these writes commit) or queues cleanup (`cleanupSpentAttempt`) puts it in `needs_reconnect`. Only while the row is still on the attempt's baseline: `setAttempt` records the row's committed account on the attempt as `baselineAccountId`, and a refusal leaves the row alone once a newer reconnect has committed a different account, so an older callback finishing late can't close a newer connection. An attempt started before this field existed has no baseline: while it is still the row's current attempt, the row's committed account stands in as its baseline (nothing newer has committed), and once superseded it never closes the row. A closed row gets `authExpiredAt` and a `lastError`. `isComposioReady` is then false, so chat (`inference.ts`), bindings (`artifactData.ts`) and every other MCP use skip the row until the user reconnects and picks the next account on purpose. Settings already shows this state as "Needs reconnect" (`apps/v2/components/settings/connectors/connector-row.tsx`); no new UI.
  - **Cleanup.** `connectors/rows.ts` queues `connectors/flow:deleteOrphanedAccount` with `ctx.scheduler.runAfter(0, ...)`. The account id comes from the attempt stored on the row, never from callback input, and the row's committed account (or a newer attempt's) is never queued; `cleanupQueuedAt` makes it once. Right before each try the worker re-checks `rows.orphanStillReferenced` (committed on any row, by index; or held by an attempt not handed to cleanup, by a bounded scan of the owner's rows) and keeps the account if so. Network errors, 429 and 5xx retry after 30s, 2m and 10m; a 404 means it is already gone. Cleanup is best effort: the account stays active for a short window before the delete, and a delete can still fail for good after the retries. The reference check and the provider DELETE are not atomic: an account committed between the two can still be deleted (accepted; the row then needs a reconnect like any expired grant). The live-attempt part of the check scans at most 500 of the owner's rows (accepted). Exact pinning of the session to the committed account is the real fix (scheduled, see Known gaps).
- **Binding cache and the connector's state.** `readCachedBinding` and `writeCachedBinding` re-read the connector row in their own transaction: same owner, `enabled`, ready (`isComposioReady`) and same revision. The stale (out-of-budget) return reuses the entry read at the start of the call; only the `claimBindingCall` mutation runs in between.

### Known gaps, scheduled

Found in review on 2026-12-24 and deliberately left out of `fes/access-gaps-2` to keep it releasable. Each needs its own change and test.

- **Integration store test reads are entry-only.** `integrations.ts:304` calls `mcpListTools(url, headers)` with no access gate; the seat is checked only when the action starts.
- **Composio verifier redemption is entry-only.** `connectors/flow.ts:191` (`client.completeAuth`) redeems the session at Composio after only the action's entry check; the seat is re-checked afterwards, in `markConnected`.
- **Seat email may be stale in display.** `membership/guard.ts:309` prefers the email stored on the seat over the Clerk mirror, so a user who changed their primary email still shows the invite-time address.
- **Locked-thread turns check access at entry only.** `lockedInference.ts:168` (`streamLockedTurn`) is checked by the `httpAction` guard when the request arrives; model steps after that are not gated the way server-side turns are.
- **Composio sessions are not pinned to an account.** `connectors/composioApi.ts` `sessionBody` (:162-176) creates Tool Router sessions without `connected_accounts`, and `connectors/flow.ts:93-94` reuses them, so at execution the session uses the user's newest ACTIVE account for the toolkit, including accounts activated after the session was created and ones `disconnect` (`connectors/flow.ts:246`) never recorded (https://docs.composio.dev/docs/sessions/connections#account-selection, https://docs.composio.dev/docs/authentication/session-cant-find-account). Refused callbacks now queue cleanup (above), which narrows this, but the fix is pinning: after `markConnected`, update the session (or create a new one) with `connected_accounts: { <toolkit>: [<committed account>] }`. A pinned session "uses exactly that account and never falls back", so it also changes how reconnect links work; not done here because the v3.1 REST field and session-update endpoint need confirming against the API reference first.
- **A superseded callback is refused without failing closed.** A callback whose attempt id no longer matches the row (`connectors/http.ts:55-80`: `checkCallback` mismatch, or `useAttempt` returning `spent`) comes from an older link the user abandoned, and Composio may have activated its account. Nothing stored identifies that older attempt or its account, and the request is unauthenticated, so the row is left as it is rather than letting an unverified caller put any row in `needs_reconnect`. Pinning closes this.
- **The verified-flow refusal leaves its account active.** `connectors/flow.ts:202` `completeVerifiedAuth` throws on ended access or a stale row without queueing cleanup (only the callback route does). Off unless `COMPOSIO_CALLBACK_VERIFIER` is set.
- **Composio callback identity verification.** The unauthenticated callback trusts the attempt id plus Composio's account lookup. Composio's callback identity verification (https://docs.composio.dev/reference/api-reference/connected-accounts#callback-identity-verification) would bind the callback to the signed-in user; `callbackVerifierEnabled()` already routes through `/connectors/verify` when it is turned on, but that is off unless `COMPOSIO_CALLBACK_VERIFIER` is set (`connectors/composioApi.ts:47`).
- **Upload provenance leftovers (fes/upload-ownership-next).** Files stored before upload records existed have no `uploads` row: no one can name them in a new send or branding change, and purge or lock still deletes them as before, including a forked chat's shared copy (pre-existing). No backfill, because attachments live inline on messages with no storage index. The ticket limit (200 unexpired per person) counts uploads, not bytes. The orphan sweep handles at most 200 files per 15 minutes (800 an hour, above one person's cap); a backlog from many people at once drains over several runs. If the upload route stores a file, fails to record it and then also fails to delete it (`upload_discard_failed` in the logs), that file has no `uploads` row and the sweep never sees it; nobody can claim it, but it uses storage until removed by hand. Fix if it shows up in logs: write a pending row before storing so the sweep covers it. An in-stream generated image whose `attachGeneratedImage` call fails (reply deleted mid-stream) has the same shape: stored, no row.
- **Locking a branch deletes another chat's shared bytes (pre-existing, not fixed).** Branching copies attachment storage ids into the new chat (`threads.ts:1191`), and locking a chat deletes every attachment blob it holds (`lockedThreads.ts:137-146`; the incognito purge in `threads.ts` does the same). The owner check stops deleting another person's file, but both chats belong to the same person, so locking either copy deletes the bytes the other still shows. Fix: delete a blob only when no other message references it (needs a storage-id index or reference count).
