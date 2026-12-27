# Cleanup report

**Partial. Tool output only: no item below has been checked by hand. Do not delete from these lists yet.**

- Done: baseline of every CI step, a dead-code scanner that covers all packages at once, and its first run at `e0aac3d`.
- Not done: checking each item by hand, any cleanup, handoffs to the threads that own the files.
- Next step: check the `apps/console`, `brand/` and `scripts/` items and clean one area per PR. On hold: about 35 threads are editing the same files.

## Baseline at e0aac3d

Install, typecheck and test steps from `.github/workflows/ci.yml` all exit 0 on Bun 1.4.4 (CI pins 1.4.5).

`apps/console` is not in CI and its build is broken. `bun run build` exits 1: Vite finishes, then `tsc --noEmit` fails on `packages/backend/convex/inference.ts:213`, where `findLast` needs the ES2023 lib and `apps/console/tsconfig.json` sets ES2022. The call arrived in `a8c260f` (Dec 23). An earlier version of this report said `594446e` (Dec 24), which is only where a shallow checkout's history starts. The one-line fix is on `fes/cloud/cleanup-2`.

## How the lists were made

`bun scripts/dead-code/scan.ts .` builds one reference graph over `apps/v2`, `apps/console`, `packages/backend` and `packages/connectors`, including `api.*` and `internal.*` paths, and walks it from the shipped entry points in `scripts/dead-code/roots.ts`. `scripts/dead-code/knip.json` is the config for a second opinion from knip 6.58.0, run from outside the repo.

The scanner can't see names built at runtime, tests that read source text, or callers outside this repo.

| Kind | Count | Meaning |
|---|---|---|
| `dead` | 67 | Nothing reaches it |
| `test-only` | 63 | Only tests reach it |
| `endpoint-uncalled` | 21 | A Convex function nothing in the repo calls |
| `endpoint-tests-only` | 17 | A Convex function only tests call |
| `file-local` | 516 | Exported, used only in its own file. Not listed here |
| `exported-for-tests` | 201 | Exported, imported only by tests. Not listed here |

## Nothing reaches it

| Where | Name | Lines |
|---|---|---|
| `apps/v2/components/fade-in-image.tsx:19` | `FadeInImage` | 61 |
| `apps/v2/components/integrations/modal-bits.tsx:25` | `ModalIconButton` | 1 |
| `apps/v2/components/marketing/page-blocks.tsx:66` | `CtaButton` | 10 |
| `apps/v2/components/open-source/open-source-announcement.tsx:24` | `OPEN_DELAY_MS` | 1 |
| `apps/v2/components/open-source/open-source-announcement.tsx:27` | `OpenSourceAnnouncement` | 19 |
| `apps/v2/components/orders/use-orders.ts:22` | `LinkedOrder` | 1 |
| `apps/v2/components/suggestion-card.tsx:13` | `COLLAPSED_HEIGHT` | 1 |
| `apps/v2/components/suggestion-card.tsx:14` | `LINE_HEIGHT` | 1 |
| `apps/v2/components/suggestion-card.tsx:15` | `PADDING_Y` | 1 |
| `apps/v2/components/suggestion-card.tsx:18` | `CAPSULE_SURFACE` | 2 |
| `apps/v2/components/suggestion-card.tsx:21` | `OPEN_TRANSITION` | 1 |
| `apps/v2/components/suggestion-card.tsx:27` | `LABEL_SWAP` | 14 |
| `apps/v2/components/suggestion-card.tsx:42` | `GLYPH_SWAP` | 7 |
| `apps/v2/components/suggestion-card.tsx:50` | `SuggestionGlyph` | 11 |
| `apps/v2/components/suggestion-card.tsx:87` | `SuggestionCard` | 168 |
| `apps/v2/components/thread/chart/chart-data.ts:105` | `seriesNames` | 3 |
| `apps/v2/components/thread/weather/weather-format.ts:17` | `formatClock` | 8 |
| `apps/v2/components/ui/avatar.tsx:57` | `AvatarBadge` | 15 |
| `apps/v2/components/ui/avatar.tsx:73` | `AvatarGroup` | 12 |
| `apps/v2/components/ui/avatar.tsx:86` | `AvatarGroupCount` | 15 |
| `apps/v2/components/ui/dropdown-menu.tsx:24` | `DropdownMenuPortal` | 3 |
| `apps/v2/components/ui/dropdown-menu.tsx:253` | `DropdownMenuShortcut` | 15 |
| `apps/v2/lib/axiom/client.ts:10` | `useLogger` | 1 |
| `apps/v2/lib/axiom/server.ts:41` | `withAxiom` | 1 |
| `apps/v2/lib/composer-draft.ts:119` | `getComposerDraftScope` | 3 |
| `apps/v2/lib/connectors-data.ts:20` | `ConnectorStatus` | 1 |
| `apps/v2/lib/dominant-color.ts:10` | `SAMPLE_SIZE` | 1 |
| `apps/v2/lib/dominant-color.ts:12` | `toBackdropCss` | 22 |
| `apps/v2/lib/dominant-color.ts:40` | `useDominantColor` | 58 |
| `apps/v2/lib/idle-storage.ts:75` | `forgetCachedWrites` | 4 |
| `apps/v2/lib/locked/stream.ts:73` | `useLockedTurn` | 6 |
| `apps/v2/lib/locked/thread-lock.ts:68` | `openBody` | 8 |
| `apps/v2/lib/locked/thread-lock.ts:79` | `openTranscript` | 11 |
| `apps/v2/lib/messages.ts:414` | `subscribeLoaded` | 6 |
| `apps/v2/lib/messages.ts:422` | `useLoadedThreadMessages` | 9 |
| `apps/v2/lib/motion.ts:57` | `paneRise` | 9 |
| `apps/v2/lib/open-source.ts:12` | `SEEN_KEY` | 1 |
| `apps/v2/lib/open-source.ts:14` | `hasSeenOpenSourceAnnouncement` | 10 |
| `apps/v2/lib/open-source.ts:25` | `markOpenSourceAnnouncementSeen` | 7 |
| `apps/v2/lib/plan.ts:24` | `isPlatinumPlan` | 3 |
| `apps/v2/lib/suggestions.ts:23` | `SUGGESTION_ICONS` | 20 |
| `apps/v2/lib/suggestions.ts:44` | `SuggestionIcon` | 1 |
| `apps/v2/lib/suggestions.ts:46` | `Suggestion` | 5 |
| `apps/v2/lib/suggestions.ts:53` | `SuggestionSlot` | 4 |
| `apps/v2/lib/suggestions.ts:63` | `OFFLINE_SUGGESTIONS` | 8 |
| `apps/v2/lib/suggestions.ts:73` | `pickFallbacks` | 20 |
| `apps/v2/lib/suggestions.ts:94` | `isSuggestionIcon` | 3 |
| `apps/v2/lib/use-block-height.ts:18` | `useBlockHeight` | 26 |
| `packages/backend/convex/axiom.ts:18` | `axiomEnabled` | 1 |
| `packages/backend/convex/braintrust.ts:56` | `braintrustEnabled` | 1 |
| `packages/backend/convex/braintrust.ts:305` | `logBraintrustFeedback` | 20 |
| `packages/backend/convex/compaction.ts:62` | `getOwnedThread` | 11 |
| `packages/backend/convex/connectors/validators.ts:34` | `ConnectAttempt` | 1 |
| `packages/backend/convex/fes/locatorConfig.ts:68` | `isSourceEnabled` | 3 |
| `packages/backend/convex/fes/schemas.ts:278` | `CompanyRef` | 1 |
| `packages/backend/convex/inference/billing.ts:51` | `SEARCH_MAX_STEPS` | 1 |
| `packages/backend/convex/inference/billing.ts:183` | `COMPACTION_GATE` | 5 |
| `packages/backend/convex/inference/billing.ts:196` | `EXTRA_USAGE_PRODUCT_ID` | 1 |
| `packages/backend/convex/inference/designTasteSkill.ts:43` | `SANDBOX_DESIGN_ADAPTER` | 10 |
| `packages/backend/convex/inference/designTasteSkill.ts:55` | `DESIGN_TASTE_SKILL` | 980 |
| `packages/backend/convex/inference/memory.ts:10` | `createRememberTool` | 34 |
| `packages/backend/convex/inference/urlSafety.ts:199` | `readJsonCapped` | 8 |
| `packages/backend/convex/membership/validators.ts:42` | `inviteStatusValidator` | 6 |
| `packages/backend/convex/posthog.ts:35` | `serverAnalyticsEnabled` | 1 |
| `packages/connectors/src/search.ts:197` | `defaultClient` | 1 |
| `packages/connectors/src/search.ts:200` | `search` | 4 |
| `packages/connectors/src/types.ts:41` | `TermsStatus` | 1 |

knip also reports these whole files as unused: `apps/v2/components/fade-in-image.tsx`, `apps/v2/components/suggestion-card.tsx`, `apps/v2/lib/dominant-color.ts`, `apps/v2/lib/suggestions.ts`, `apps/v2/lib/use-block-height.ts`.

## Only tests reach it

Some of this may be waiting for a feature, such as the Zinc sandbox client and the sharing teams helpers.

| Where | Name | Lines |
|---|---|---|
| `apps/v2/lib/composer-draft.ts:68` | `plainDraftVersion` | 3 |
| `apps/v2/lib/fes-locations.ts:144` | `companyLocationEntry` | 3 |
| `apps/v2/lib/fes-locations.ts:149` | `resetCompanyLocations` | 7 |
| `apps/v2/lib/locked/stream.ts:98` | `readLockedTurn` | 3 |
| `apps/v2/lib/locked/stream.ts:158` | `isLockedTurnRunning` | 3 |
| `apps/v2/lib/posthog.ts:9` | `analyticsEnabled` | 1 |
| `apps/v2/lib/team-access.ts:30` | `GATE_EXEMPT` | 2 |
| `apps/v2/lib/team-access.ts:33` | `isGateExempt` | 3 |
| `packages/backend/convex/builtinSkills/brandResources.ts:172` | `BRAND_DOMAINS` | 3 |
| `packages/backend/convex/builtinSkills/brandResources.ts:177` | `isAllowedManufacturerUrl` | 13 |
| `packages/backend/convex/builtinSkills/brandResources.ts:192` | `brandResourceUrls` | 7 |
| `packages/backend/convex/membership/emailVerification.ts:73` | `verifyPrimaryEmail` | 7 |
| `packages/backend/convex/membership/guard.ts:63` | `AccessContext` | 5 |
| `packages/backend/convex/membership/guard.ts:524` | `requireAccess` | 19 |
| `packages/backend/convex/membership/guard.ts:545` | `requireUserId` | 4 |
| `packages/backend/convex/membership/guard.ts:573` | `isGuarded` | 7 |
| `packages/backend/convex/membership/guard.ts:666` | `actionGeneric` | 4 |
| `packages/backend/convex/membership/publicAllowlist.ts:44` | `GATED_IN_IMPLEMENTATION` | 8 |
| `packages/backend/convex/procurement/zincSandbox.ts:25` | `ZINC_API` | 1 |
| `packages/backend/convex/procurement/zincSandbox.ts:26` | `INTENT_KEY` | 1 |
| `packages/backend/convex/procurement/zincSandbox.ts:27` | `DEFAULT_TIMEOUT_MS` | 1 |
| `packages/backend/convex/procurement/zincSandbox.ts:28` | `DEFAULT_ATTEMPTS` | 1 |
| `packages/backend/convex/procurement/zincSandbox.ts:30` | `ZincSandboxConfig` | 8 |
| `packages/backend/convex/procurement/zincSandbox.ts:39` | `Reply` | 1 |
| `packages/backend/convex/procurement/zincSandbox.ts:41` | `ZincSandboxClient` | 3 |
| `packages/backend/convex/procurement/zincSandbox.ts:45` | `createZincSandboxClient` | 72 |
| `packages/backend/convex/procurement/zincSandbox.ts:118` | `zincCodeOf` | 4 |
| `packages/backend/convex/procurement/zincSandbox.ts:123` | `httpError` | 16 |
| `packages/backend/convex/procurement/zincSandbox.ts:140` | `readOrder` | 11 |
| `packages/backend/convex/procurement/zincSandbox.ts:152` | `getZincOrder` | 11 |
| `packages/backend/convex/procurement/zincSandbox.ts:164` | `findZincOrderByIntent` | 23 |
| `packages/backend/convex/procurement/zincSandbox.ts:188` | `placeZincOrder` | 37 |
| `packages/backend/convex/procurement/zincSandbox.ts:226` | `newZincIdempotencyKey` | 3 |
| `packages/backend/convex/procurement/zincSandbox.ts:230` | `orderBody` | 29 |
| `packages/backend/convex/procurement/zincSandbox.ts:261` | `intentProblem` | 18 |
| `packages/backend/convex/procurement/zincSnapshot.ts:15` | `nullableString` | 1 |
| `packages/backend/convex/procurement/zincSnapshot.ts:17` | `checkpointSchema` | 5 |
| `packages/backend/convex/procurement/zincSnapshot.ts:23` | `trackingSchema` | 7 |
| `packages/backend/convex/procurement/zincSnapshot.ts:31` | `zincOrderWireSchema` | 30 |
| `packages/backend/convex/procurement/zincSnapshot.ts:62` | `ZincOrderWire` | 1 |
| `packages/backend/convex/procurement/zincSnapshot.ts:67` | `zincOrderListWireSchema` | 8 |
| `packages/backend/convex/procurement/zincSnapshot.ts:76` | `STATUS` | 8 |
| `packages/backend/convex/procurement/zincSnapshot.ts:85` | `TERMINAL` | 6 |
| `packages/backend/convex/procurement/zincSnapshot.ts:93` | `safeZincCode` | 5 |
| `packages/backend/convex/procurement/zincSnapshot.ts:100` | `utc` | 3 |
| `packages/backend/convex/procurement/zincSnapshot.ts:104` | `shipment` | 13 |
| `packages/backend/convex/procurement/zincSnapshot.ts:118` | `delivery` | 8 |
| `packages/backend/convex/procurement/zincSnapshot.ts:127` | `toSnapshot` | 33 |
| `packages/backend/convex/procurement/zincTypes.ts:7` | `ZincAccountRoute` | 1 |
| `packages/backend/convex/procurement/zincTypes.ts:9` | `ZincAddress` | 12 |
| `packages/backend/convex/procurement/zincTypes.ts:22` | `ZincOrderIntent` | 13 |
| `packages/backend/convex/procurement/zincTypes.ts:36` | `ZincOrderStatus` | 8 |
| `packages/backend/convex/procurement/zincTypes.ts:45` | `ZincDelivery` | 7 |
| `packages/backend/convex/procurement/zincTypes.ts:53` | `ZincShipment` | 8 |
| `packages/backend/convex/procurement/zincTypes.ts:63` | `ZincOrderSnapshot` | 17 |
| `packages/backend/convex/procurement/zincTypes.ts:81` | `ZincPlacement` | 7 |
| `packages/backend/convex/procurement/zincTypes.ts:89` | `ZincErrorCode` | 15 |
| `packages/backend/convex/procurement/zincTypes.ts:105` | `RETRYABLE` | 7 |
| `packages/backend/convex/procurement/zincTypes.ts:114` | `ZincError` | 13 |
| `packages/backend/convex/sharing/teams.ts:39` | `teamIdsFor` | 19 |
| `packages/backend/convex/sharing/teams.ts:78` | `addTeamMember` | 45 |
| `packages/backend/convex/sharing/teams.ts:125` | `removeTeamMember` | 8 |
| `packages/backend/convex/sharing/threadAccess.ts:47` | `ADMIN_READ_SHIPPED` | 1 |

## Convex functions with no caller in the repo

Not safe to delete on this evidence. An open tab on an older bundle, a scheduled job, or an operator running `npx convex run` can still call them.

| Where | Name | Registered as |
|---|---|---|
| `packages/backend/convex/agentApprovals.ts:594` | `continueAfterApproval` | `internalMutation` |
| `packages/backend/convex/artifactBackfill.ts:114` | `run` | `internalAction` |
| `packages/backend/convex/compaction.ts:143` | `getThreadCompactionState` | `internalQuery` |
| `packages/backend/convex/connectors/rows.ts:1247` | `deleteRow` | `internalMutation` |
| `packages/backend/convex/folders.ts:125` | `reorderFolders` | `mutation` |
| `packages/backend/convex/homeSuggestions.ts:59` | `get` | `query` |
| `packages/backend/convex/homeSuggestions.ts:76` | `dismiss` | `mutation` |
| `packages/backend/convex/homeSuggestions.ts:212` | `replenish` | `action` |
| `packages/backend/convex/lockedThreads.ts:780` | `beatLockedTurn` | `mutationGeneric` |
| `packages/backend/convex/memory.ts:41` | `listMemories` | `query` |
| `packages/backend/convex/memory.ts:56` | `getMemoriesByIds` | `query` |
| `packages/backend/convex/memory.ts:108` | `updateMemory` | `mutation` |
| `packages/backend/convex/memory.ts:126` | `deleteMemory` | `mutation` |
| `packages/backend/convex/memory.ts:138` | `clearMemories` | `mutation` |
| `packages/backend/convex/memory.ts:200` | `recordMemories` | `internalMutation` |
| `packages/backend/convex/memory.ts:232` | `recordMemoriesForUser` | `internalMutation` |
| `packages/backend/convex/memory.ts:245` | `listMemoryTextsForUser` | `internalQuery` |
| `packages/backend/convex/slotRewards.ts:153` | `reconcile` | `mutation` |
| `packages/backend/convex/threads.ts:602` | `setModel` | `mutationGeneric` |
| `packages/backend/convex/userContext.ts:21` | `report` | `mutation` |
| `packages/backend/convex/zeroRetention.ts:80` | `zdrSnapshot` | `internalQuery` |

Called only by tests:

| Where | Name | Registered as |
|---|---|---|
| `packages/backend/convex/agents.ts:144` | `getAgent` | `query` |
| `packages/backend/convex/connectors/flow.ts:126` | `deleteOrphanedAccount` | `internalAction` |
| `packages/backend/convex/connectors/migrate.ts:60` | `legacyRows` | `internalMutation` |
| `packages/backend/convex/connectors/migrate.ts:95` | `pinSessions` | `internalMutation` |
| `packages/backend/convex/connectors/migrate.ts:136` | `health` | `internalQuery` |
| `packages/backend/convex/connectors/migrate.ts:185` | `listingAuthConfigHealth` | `internalQuery` |
| `packages/backend/convex/membership/admin.ts:75` | `listWorkspaces` | `query` |
| `packages/backend/convex/membership/members.ts:161` | `bootstrapOwner` | `internalMutation` |
| `packages/backend/convex/messageQueue.ts:233` | `drain` | `internalMutation` |
| `packages/backend/convex/messages.ts:556` | `listForThread` | `queryGeneric` |
| `packages/backend/convex/modulePreferences.ts:72` | `save` | `existingSeatMutation` |
| `packages/backend/convex/serviceRequests/requests.ts:122` | `create` | `mutation` |
| `packages/backend/convex/serviceRequests/requests.ts:224` | `list` | `query` |
| `packages/backend/convex/serviceRequests/requests.ts:321` | `cancel` | `mutation` |
| `packages/backend/convex/threads.ts:232` | `listForCurrentUser` | `queryGeneric` |
| `packages/backend/convex/uploads/migrate.ts:56` | `untrackAfterRollback` | `internalMutation` |
| `packages/backend/convex/uploads/migrate.ts:99` | `trackingHealth` | `internalQuery` |

## Unused locals and imports

From `tsc --noUnusedLocals --noUnusedParameters`. Connectors and the console's own files have none.

| Where | Name |
|---|---|
| `apps/v2/components/question-form.tsx:17` | `QuestionSpec` |
| `apps/v2/components/thread/question-card.tsx:45` | `question` |
| `packages/backend/convex/agentKit/agents.test.ts:3` | `afterEach` |
| `packages/backend/convex/agentKit/agents.test.ts:3` | `beforeEach` |
| `packages/backend/convex/agentKit/agents.test.ts:3` | `vi` |
| `packages/backend/convex/agentKit/agents.test.ts:5` | `internal` |
| `packages/backend/convex/agentKit/agents.test.ts:6` | `Id` |
| `packages/backend/convex/compaction.ts:62` | `getOwnedThread` |
| `packages/backend/convex/inference.ts:3` | `ConvexError` |
| `packages/backend/convex/integrations.ts:527` | `row` |
| `packages/backend/convex/skills.ts:297` | `row` |
| `packages/backend/convex/slots/billing.ts:1` | `Customer` |

## Dependencies knip flags

Not checked. Both are in `apps/v2/package.json`, which the `ci` thread owns: `mermaid` (dependency) and `@types/katex` (dev dependency). `apps/v2/lib/axiom/server.ts:1` imports `server-only`, which that `package.json` does not list.
