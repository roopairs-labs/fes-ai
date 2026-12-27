# Board

One row per crew thread. The OPS Board keeper syncs this every 15 minutes from the Captain's roster, live thread status and the PRs into `fes/cloud-integration`. "working" includes threads parked on their own subagents, CI or a timer.

Last change: 2026-12-26 22:24 PT.

51 threads: 51 working. PRs into the branch: 0 open, 0 merged, 0 closed.

| # | Item | Thread | Model | Branch | Paths owned | Status | PR |
|---|---|---|---|---|---|---|---|
| A1 | Repo map | FESA-2 | Claude Fable 5.2 | `fes/cloud/repo-map` | `docs/fes/cloud/MAP.md`, `scripts/check-repo-map.ts` | working |  |
| A2 | Mac-only branches | FESA-4 | Claude Opus 5.6 | `fes/cloud/mac-backup-reconcile` | `docs/fes/cloud/mac-backup-reconcile.md`, `packages/backend/convex/skillStore.ts`, `packages/backend/convex/skillStore.test.ts` | working |  |
| A3 | Branch census | FESA-6 | Claude Fable 5.2 | `fes/cloud/branch-census` | `docs/fes/cloud/branch-census.md` | working |  |
| B4 | Workspaces | FESA-23 | Claude Opus 5.6 | `fes/cloud/workspaces` | `packages/backend/convex/membership/**`, `apps/v2/components/team/{team-view.tsx, team-parts.tsx, team.test.tsx, your-seat.tsx, your-seat.test.tsx}`, `apps/v2/lib/{team-api.ts, workspace-seat.ts, workspace-seat.test.ts}` | working |  |
| B4-9 | Lead: shared shapes | FESA-19 | Claude Fable 5.2 | `fes/cloud/workspace-shapes` | `packages/backend/convex/schema.ts`, `packages/backend/convex/validators.ts`, `docs/fes/cloud/workspaces-shapes.md`, shared type files | working |  |
| B5 | Onboarding chat | FESA-26 | Claude Fable 5.2 | `fes/cloud/onboarding-chat` | none claimed yet | working |  |
| B6 | Modules | FESA-29 | Claude Opus 5.6 | `fes/cloud/modules` | `packages/backend/convex/workspaceModules/**`, `packages/backend/convex/modulePreferences/**`, `apps/v2/components/module-setup/**`, `packages/backend/convex/{workspaceModules.ts, modulePreferences.ts}`, `apps/v2/components/{sidebar.tsx, workspace-module-page.tsx, workspace-module-page.test.tsx}`, `apps/v2/components/mobile/{tab-bar.tsx, tab-sections.ts}`, `apps/v2/components/settings/sidebar-modules-card.tsx`, `apps/v2/components/team/{member-access-dialog.tsx, member-access-model.ts, member-access-panel.tsx, member-access-saves.ts, member-access.test.tsx}`, `apps/v2/lib/{module-preferences.ts, module-preferences-data.ts, module-setup-dismissal.ts, workspace-modules.ts}` | working |  |
| B7 | Chat sharing | FESA-33 | Claude Fable 5.2 | `fes/cloud/chat-sharing` | `packages/backend/convex/sharing/**`, `packages/backend/convex/shareLinks.ts` | working |  |
| B8 | Email guests | FESA-37 | Claude Opus 5.6 | `fes/cloud/email-guests` | `packages/backend/convex/guests/**`, `docs/fes/cloud/decisions/email-guests.md`, `apps/v2/app/guest/**`, `apps/v2/components/guest/**` | working |  |
| B9 | Admin read of private chats | FESA-41 | Claude Fable 5.2 | `fes/cloud/admin-read` | `packages/backend/convex/adminRead/**`, `apps/v2/components/admin-read/**`, `docs/fes/cloud/decisions/admin-read.md` | working |  |
| B10 | Invite sign-up copy | FESA-44 | Claude Opus 5.6 | `fes/cloud/invite-signup-copy` | `apps/v2/components/auth/sign-up-panel.tsx`, `apps/v2/lib/team-access.ts`, `apps/v2/lib/team-access.test.ts`, the files origin/fes/invite-signup-copy changes (claim them after reading the diff) | working |  |
| B11 | Diagrams in Safari | FESA-47 | Claude Fable 5.2 | `fes/cloud/mermaid-safari` | `apps/v2/mermaid-runtime/**` | working |  |
| B12 | Map | FESA-16 | Claude Opus 5.6 | `fes/cloud/map` | `apps/v2/components/thread/fes/map/**`, `apps/v2/components/thread/fes/listing-results.tsx`, `apps/v2/components/thread/fes/listing-row.tsx`, `apps/v2/components/thread/fes/locator-results.tsx`, `apps/v2/lib/fes-locations.ts`, `apps/v2/lib/fes-map-selection.ts` | working |  |
| B13 | Manufacturer locator | FESA-20 | Claude Fable 5.2 | `fes/cloud/locator` | `packages/connectors/**`, `packages/backend/convex/fes/locator*` | working |  |
| B14 | Agents layer | FESA-24 | Claude Opus 5.6 | `fes/cloud/agents` | `packages/backend/convex/agents.ts`, `packages/backend/convex/agentKit/**`, `packages/backend/convex/agentApprovals.ts` | working |  |
| B15 | Bring your own key or plan | FESA-28 | Claude Fable 5.2 | `fes/cloud/byok` | `packages/backend/convex/modelKeys/**`, `packages/backend/convex/modelKeys.test.ts` | working |  |
| B16 | Orders | FESA-32 | Claude Opus 5.6 | `fes/cloud/orders` | `packages/backend/convex/procurement/**`, `apps/v2/components/orders/**`, `packages/backend/convex/{procurement.ts, storeSearch.ts}`, `packages/backend/tests/{zinc.test.ts, zincSandbox.test.ts}`, `docs/fes/zinc-integration.md`, `apps/v2/app/(shell)/orders/page.tsx`, `apps/v2/components/thread/{purchase-request.ts, purchase-request.test.ts, purchase-request-cta.tsx, purchase-request-cta.test.tsx, purchase-request-review.tsx, purchase-request-review.test.tsx, review-submission.ts, review-submission.test.ts, store-search.ts, store-search.test.tsx, store-search-panel.tsx}` | working |  |
| B17 | Service requests | FESA-36 | Claude Fable 5.2 | `fes/cloud/service-requests` | `packages/backend/convex/serviceRequests/**`, `apps/v2/components/requests/**`, `apps/v2/app/(shell)/requests/**` | working |  |
| B18 | Free-tier caps and metering | FESA-40 | Claude Opus 5.6 | `fes/cloud/metering` | `packages/backend/convex/freeTier/**`, `packages/backend/convex/{freeTier.test.ts, usageLedger.ts, messageLimits.ts}`, `apps/v2/lib/{free-tier.ts, free-tier.test.ts, use-free-tier.ts}`, `apps/v2/components/free-tier-note.tsx`, `packages/backend/tests/freeTierPolicy.test.ts`, `apps/v2/components/thread/{free-cap-banner.tsx, free-cap-banner.test.tsx}` | working |  |
| B19 | Integrations | FESA-43 | Claude Fable 5.2 | `fes/cloud/integrations` | `packages/backend/convex/composio.ts`, `packages/backend/convex/integrations.ts`, `packages/backend/convex/integrationStore.ts`, `packages/backend/convex/integrationScan.ts`, `packages/backend/convex/connectors/**`, connect page in apps/v2 (claimed) | working |  |
| B20 | Uploads | FESA-46 | Claude Opus 5.6 | `fes/cloud/uploads` | `packages/backend/convex/uploads/**`, `apps/v2/lib/{attachments.ts, use-attachments.ts, upload-errors.ts, upload-errors.test.ts, upload-size.test.ts}`, `apps/v2/components/composer-attachments.tsx`, `packages/backend/convex/threads.ts`, `packages/backend/convex/_generated/api.d.ts`, `docs/fes/{convex-standard.md, workspaces-sharing-onboarding.md}` | working |  |
| C21 | Authorization review | FESA-17 | Claude Fable 5.2 | `fes/cloud/authz-review` | `packages/backend/tests/authz/**` | working |  |
| C22 | Workspace isolation tests | FESA-21 | Claude Opus 5.6 | `fes/cloud/isolation-tests` | `packages/backend/tests/isolation/**` | working |  |
| C23 | Prompt-injection and egress red team | FESA-25 | Claude Fable 5.2 | `fes/cloud/redteam` | `packages/backend/tests/redteam/**` | working |  |
| C24 | Browser tests | FESA-30 | Claude Opus 5.6 | `fes/cloud/browser-tests` | `apps/v2/e2e/**` | working |  |
| C25 | Coverage gaps | FESA-34 | Claude Fable 5.2 | `fes/cloud/coverage-gaps` | `**/*.coverage.test.ts`, `docs/fes/cloud/coverage-gaps.md` | working |  |
| C26 | Accessibility | FESA-39 | Claude Opus 5.6 | `fes/cloud/a11y` | `docs/fes/cloud/a11y-audit.md` | working |  |
| C27 | Mobile | FESA-42 | Claude Fable 5.2 | `fes/cloud/mobile` | `docs/fes/cloud/mobile-audit.md` | working |  |
| C28 | Long-session hygiene and performance | FESA-45 | Claude Opus 5.6 | `fes/cloud/perf-hygiene` | `docs/fes/cloud/perf-hygiene-audit.md` | working |  |
| C29 | Error handling | FESA-48 | Claude Fable 5.2 | `fes/cloud/error-handling` | `docs/fes/cloud/error-handling-audit.md` | working |  |
| C30 | Dependencies | FESA-18 | Claude Opus 5.6 | `fes/cloud/dependencies` | `docs/fes/cloud/dependencies.md` | working |  |
| C31 | CI | FESA-22 | Claude Fable 5.2 | `fes/cloud/ci` | `.github/workflows/ci.yml`, `**/package.json`, `bun.lock`, root tool config | working |  |
| C32 | Cleanup | FESA-27 | Claude Opus 5.6 | `fes/cloud/cleanup` | `docs/fes/cloud/cleanup-report.md` | working |  |
| D33 | Graded question set | FESA-31 | Claude Fable 5.2 | `fes/cloud/question-set` | `packages/backend/tests/answer-quality/**`, `docs/fes/cloud/answer-quality.md` | working |  |
| D34 | Persona and system prompt | FESA-35 | Claude Opus 5.6 | `fes/cloud/persona` | `packages/backend/convex/prompts.ts`, `packages/backend/tests/replyShape.test.ts`, `packages/backend/convex/builtinSkills/troubleshooting.ts`, `packages/backend/tests/prompts.test.ts`, `packages/backend/tests/qaPromptRules.test.ts`, `packages/backend/tests/systemPromptSafety.test.ts` | working |  |
| D35 | Tool-call behavior | FESA-38 | Claude Fable 5.2 | `fes/cloud/tool-calls` | `packages/backend/convex/fes/**`, tool-call tests | working |  |
| E36 | Competitors | FESA-8 | Claude Opus 5.6 | `fes/cloud/competitors` | `docs/fes/cloud/competitors.md` | working |  |
| E37 | Monetization | FESA-11 | Claude Fable 5.2 | `fes/cloud/monetization` | `docs/fes/cloud/monetization.md` | working |  |
| E38 | Positioning | FESA-13 | Claude Opus 5.6 | `fes/cloud/positioning` | `docs/fes/cloud/positioning.md` | working |  |
| E39a | Connectors: Ecotrak | FESA-15 | Claude Fable 5.2 | `fes/cloud/connector-ecotrak` | `docs/fes/cloud/connectors/ecotrak.md` | working |  |
| E39b | Connectors: ServiceChannel | FESA-3 | Claude Opus 5.6 | `fes/cloud/connector-servicechannel` | `docs/fes/cloud/connectors/servicechannel.md` | working |  |
| E39c | Connectors: Makini | FESA-5 | Claude Fable 5.2 | `fes/cloud/connector-makini` | `docs/fes/cloud/connectors/makini.md` | working |  |
| E40 | FES AI and FES Directory | FESA-7 | Claude Opus 5.6 | `fes/cloud/fes-ai-directory` | `docs/fes/cloud/fes-ai-and-directory.md` | working |  |
| E41 | Coverage data | FESA-9 | Claude Fable 5.2 | `fes/cloud/coverage-data` | `docs/fes/cloud/coverage-data-plan.md` | working |  |
| E42 | Docs | FESA-10 | Claude Opus 5.6 | `fes/cloud/dev-docs` | `docs/fes/cloud/dev-onboarding.md`, `docs/fes/cloud/runbooks/**`, `docs/fes/cloud/architecture.md` | working |  |
| E43 | Beta feedback loop | FESA-12 | Claude Fable 5.2 | `fes/cloud/beta-feedback` | `docs/fes/cloud/beta-feedback-loop.md` | working |  |
|  | Review desk | FESA-49 | Claude Fable 5.2 | none (reviews only) | none, reviews of Claude Opus 5.6 builds, even PR numbers | working |  |
|  | Review desk | FESA-50 | Claude Fable 5.2 | none (reviews only) | none, reviews of Claude Opus 5.6 builds, odd PR numbers | working |  |
|  | Review desk | FESA-51 | Claude Opus 5.6 | none (reviews only) | none, reviews of Claude Fable 5.2 builds, even PR numbers | working |  |
|  | Review desk | FESA-52 | Claude Opus 5.6 | none (reviews only) | none, reviews of Claude Fable 5.2 builds, odd PR numbers | working |  |
| OPS | Board keeper | FESA-14 | Claude Opus 5.6 | `fes/cloud/ops-board` | `ops/**` | working (syncs every 15 min) | direct push to `ops/**` |
