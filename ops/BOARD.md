# Board

Kept by the release owner (FESA-53) and updated with each release. Assignments come from the Captain's roster.

Last change: 2026-12-26 23:23 PT.

64 threads: 47 working, 17 stopped. PRs into `fes/cloud-integration`: 30 open, 10 merged, 0 closed.

## Releases to production

| Release | When (PT) | Included | main | Result |
|---|---|---|---|---|
| 1 | Dec 26, 22:54 | fes-ai#2 skill installs re-check the member seat | `23d5fce` | Live. Signed-out smoke test passed, nothing new against the baseline. Installing a skill while signed in was not checked in production. /about was already broken for signed-out visitors and stayed so. |
| 2 | Dec 26, 23:03 | fes-ai#8 free plan file cap uses the real file size; fes-ai#4 report on the Mac backup branches | `93ac2ae` | Live. Signed-out smoke test passed, nothing new against the baseline. Attaching a file while signed in was not checked in production. /about was already broken for signed-out visitors and stayed so. |
| 3 | Dec 26, 23:11 | fes-ai#15 a used invite link has a Sign in or Open FES AI button; fes-ai#7 integration installs re-check the member seat; fes-ai#10 browser tests in CI | `79bf350` | Live. Signed-out smoke test passed, nothing new against release 2. A real used invite link and installing an integration while signed in were not checked in production. /about was already broken for signed-out visitors and stayed so. |
| 4 | Dec 26, 23:19 | fes-ai#13 map fixes; fes-ai#12 diagrams in Safari; fes-ai#16 a branched chat keeps its agent; fes-ai#17 tests only | `4bbff38` | Live. Nothing new against release 3. Diagrams draw in Chromium and WebKit. Three public pages (/about, /about/slots, /platinum) show an error screen to signed-out visitors, as they did before release 1. The map and branching a chat were not checked in production. |

## Threads

| # | Item | Thread | Model | Branch | Paths owned | Status | PR |
|---|---|---|---|---|---|---|---|
| A2 | Mac-only branches | FESA-4 | Claude Opus 5.6 | fes/cloud/mac-backup-reconcile | docs/fes/cloud/mac-backup-reconcile.md | working | [#4](https://github.com/roopairs-labs/fes-ai/pull/4) merged, [#2](https://github.com/roopairs-labs/fes-ai/pull/2) merged |
| E43 | Beta feedback loop | FESA-12 | Claude Fable 5.2 | fes/cloud/beta-feedback | docs/fes/cloud/beta-feedback-loop.md | working |  |
| B4-9 | lead: shared shapes | FESA-19 | Claude Opus 5.6 | fes/cloud/workspace-shapes | packages/backend/convex/schema.ts, packages/backend/convex/validators.ts, shared type files, docs/fes/cloud/workspaces-shapes.md | working | [#24](https://github.com/roopairs-labs/fes-ai/pull/24) open, [#34](https://github.com/roopairs-labs/fes-ai/pull/34) open |
| B4 | Workspaces | FESA-23 | Claude Opus 5.6 | fes/cloud/workspaces | packages/backend/convex/membership/** and the workspace screens in apps/v2 that you claim | working | [#5](https://github.com/roopairs-labs/fes-ai/pull/5) open |
| B6 | Modules | FESA-29 | Claude Opus 5.6 | fes/cloud/modules | packages/backend/convex/workspaceModules/**, workspaceModules.ts, modulePreferences/**, modulePreferences.ts, and the sidebar and module UI in apps/v2 that you claim | working | [#38](https://github.com/roopairs-labs/fes-ai/pull/38) open |
| B7 | Chat sharing | FESA-33 | Claude Opus 5.6 | fes/cloud/chat-sharing | packages/backend/convex/sharing/**, packages/backend/convex/shareLinks.ts, and the share UI in apps/v2 that you claim | working | [#35](https://github.com/roopairs-labs/fes-ai/pull/35) open |
| B10 | Invite sign-up copy | FESA-44 | Claude Opus 5.6 | fes/cloud/invite-signup-copy | the files origin/fes/invite-signup-copy changes (claim them after reading the diff) | working | [#15](https://github.com/roopairs-labs/fes-ai/pull/15) merged, [#27](https://github.com/roopairs-labs/fes-ai/pull/27) open |
| B11 | Diagrams in Safari | FESA-47 | Claude Opus 5.6 | fes/cloud/mermaid-safari | apps/v2/mermaid-runtime/** and the mermaid components in apps/v2 that you claim | working | [#12](https://github.com/roopairs-labs/fes-ai/pull/12) merged, [#22](https://github.com/roopairs-labs/fes-ai/pull/22) open |
| B12 | Map | FESA-16 | Claude Opus 5.6 | fes/cloud/map | the map and result-list components in apps/v2 that you claim | working | [#13](https://github.com/roopairs-labs/fes-ai/pull/13) merged |
| B13 | Manufacturer locator | FESA-20 | Claude Opus 5.6 | fes/cloud/locator | packages/connectors/**, packages/backend/convex/fes/locator* | working |  |
| B14 | Agents layer | FESA-24 | Claude Opus 5.6 | fes/cloud/agents | packages/backend/convex/agents.ts, packages/backend/convex/agentKit/**, packages/backend/convex/agentApprovals.ts, and the agents UI in apps/v2 that you claim | working | [#11](https://github.com/roopairs-labs/fes-ai/pull/11) open, [#16](https://github.com/roopairs-labs/fes-ai/pull/16) merged, [#20](https://github.com/roopairs-labs/fes-ai/pull/20) open |
| B15 | Bring your own key or plan | FESA-28 | Claude Opus 5.6 | fes/cloud/byok | packages/backend/convex/modelKeys/**, packages/backend/convex/modelKeys.test.ts, and the key settings UI in apps/v2 that you claim | working | [#33](https://github.com/roopairs-labs/fes-ai/pull/33) open |
| B16 | Orders | FESA-32 | Claude Opus 5.6 | fes/cloud/orders | packages/backend/convex/procurement/**, packages/backend/convex/procurement.ts, and the orders UI in apps/v2 that you claim | working |  |
| B17 | Service requests | FESA-36 | Claude Opus 5.6 | fes/cloud/service-requests | packages/backend/convex/serviceRequests/** and the service request UI in apps/v2 that you claim | working |  |
| B18 | Free-tier caps and metering | FESA-40 | Claude Opus 5.6 | fes/cloud/metering | packages/backend/convex/freeTier/**, packages/backend/convex/freeTier.test.ts, packages/backend/convex/usageLedger.ts, packages/backend/convex/messageLimits.ts, and the limit messages UI in apps/v2 that you claim | working | [#18](https://github.com/roopairs-labs/fes-ai/pull/18) open |
| B19 | Integrations | FESA-43 | Claude Opus 5.6 | fes/cloud/integrations | packages/backend/convex/composio.ts, integrations.ts, integrationStore.ts, integrationScan.ts, packages/backend/convex/connectors/**, connect page in apps/v2 (claimed) | working | [#7](https://github.com/roopairs-labs/fes-ai/pull/7) merged |
| B20 | Uploads | FESA-46 | Claude Opus 5.6 | fes/cloud/uploads | packages/backend/convex/uploads/** and the upload UI in apps/v2 that you claim | working | [#8](https://github.com/roopairs-labs/fes-ai/pull/8) merged |
| C21 | Authorization review | FESA-17 | Claude Opus 5.6 | fes/cloud/authz-review | packages/backend/tests/authz/** (new) | working | [#29](https://github.com/roopairs-labs/fes-ai/pull/29) open |
| C22 | Workspace isolation tests | FESA-21 | Claude Opus 5.6 | fes/cloud/isolation-tests | packages/backend/tests/isolation/** (new) | working |  |
| C23 | Prompt-injection and egress red team | FESA-25 | Claude Opus 5.6 | fes/cloud/redteam | packages/backend/tests/redteam/** (new) | working | [#32](https://github.com/roopairs-labs/fes-ai/pull/32) open |
| C24 | Browser tests | FESA-30 | Claude Opus 5.6 | fes/cloud/browser-tests | apps/v2/e2e/** (new), except subfolders other threads claim (apps/v2/e2e/mermaid/ is slug mermaid-safari's) | working |  |
| C25 | Coverage gaps | FESA-34 | Claude Opus 5.6 | fes/cloud/coverage-gaps | new test files you create (name them *.coverage.test.ts beside the code they test) and docs/fes/cloud/coverage-gaps.md | working |  |
| C26 | Accessibility | FESA-39 | Claude Opus 5.6 | fes/cloud/a11y | docs/fes/cloud/a11y-audit.md and the files you claim area by area | working | [#26](https://github.com/roopairs-labs/fes-ai/pull/26) open |
| C28 | Long-session hygiene and performance | FESA-45 | Claude Opus 5.6 | fes/cloud/perf-hygiene | docs/fes/cloud/perf-hygiene-audit.md and the files you claim area by area | working |  |
| C29 | Error handling | FESA-48 | Claude Opus 5.6 | fes/cloud/error-handling | docs/fes/cloud/error-handling-audit.md and the files you claim area by area | working | [#21](https://github.com/roopairs-labs/fes-ai/pull/21) open, [#39](https://github.com/roopairs-labs/fes-ai/pull/39) open |
| C30 | Dependencies | FESA-18 | Claude Opus 5.6 | fes/cloud/dependencies | docs/fes/cloud/dependencies.md | working |  |
| C31 | CI | FESA-22 | Claude Opus 5.6 | fes/cloud/ci | .github/workflows/ci.yml, every package.json, bun.lock, root tool config | working | [#10](https://github.com/roopairs-labs/fes-ai/pull/10) merged, [#23](https://github.com/roopairs-labs/fes-ai/pull/23) open |
| C32 | Cleanup | FESA-27 | Claude Opus 5.6 | fes/cloud/cleanup | docs/fes/cloud/cleanup-report.md and the files you claim area by area | working | [#31](https://github.com/roopairs-labs/fes-ai/pull/31) open |
| D33 | Graded question set | FESA-31 | Claude Opus 5.6 | fes/cloud/question-set | packages/backend/tests/answer-quality/** (new) and docs/fes/cloud/answer-quality.md | working | [#40](https://github.com/roopairs-labs/fes-ai/pull/40) open |
| D35 | Tool-call behavior | FESA-38 | Claude Opus 5.6 | fes/cloud/tool-calls | packages/backend/convex/fes/** except fes/locator*, tool-call tests | working |  |
|  | Review desk | FESA-49 | Claude Opus 5.6 | none (reviews only) | review desk: even PRs not divisible by 4 | working |  |
|  | Review desk | FESA-50 | Claude Opus 5.6 | none (reviews only) | review desk: PRs with remainder 3 when divided by 4 | working |  |
|  | Review desk | FESA-51 | Claude Opus 5.6 | none (reviews only) | reviews of even PR numbers, any builder | working |  |
|  | Review desk | FESA-52 | Claude Opus 5.6 | none (reviews only) | reviews of odd PR numbers, any builder | working |  |
| REL | Release owner | FESA-53 | Claude Opus 5.6 | fes/cloud-integration, main by PR | merges into fes/cloud-integration, releases to main, ops/** | working |  |
| F48 | Sessions and the user mirror (P1) | FESA-54 | Claude Opus 5.6 | fes/cloud/clerk-sessions | packages/backend/convex/clerk.ts, packages/backend/convex/http.ts, the clerkUsers mirror code and the tests you create | working |  |
| F45 | Clerk capability audit (P1) | FESA-55 | Claude Opus 5.6 | fes/cloud/clerk-audit | docs/fes/cloud/clerk-audit.md and the files you claim for the no-regret implementations | working |  |
| G49 | Schema and query review (P1) | FESA-56 | Claude Opus 5.6 | fes/cloud/schema-query-review | docs/fes/cloud/convex-review.md and the files you claim | working | [#43](https://github.com/roopairs-labs/fes-ai/pull/43) open, [#45](https://github.com/roopairs-labs/fes-ai/pull/45) open |
| G52 | Jobs and retries (P1) | FESA-57 | Claude Opus 5.6 | fes/cloud/jobs-retries | packages/backend/convex/crons.ts and the shared idempotency and retry helpers you create | working | [#44](https://github.com/roopairs-labs/fes-ai/pull/44) open |
| H56 | Custom MCP servers (P1) | FESA-58 | Claude Opus 5.6 | fes/cloud/custom-mcp | packages/backend/convex/mcpServers.ts, packages/backend/convex/mcpOAuthFlow.ts, the add-your-own MCP UI in apps/v2 that you claim, and docs/fes/cloud/custom-mcp.md | working | [#37](https://github.com/roopairs-labs/fes-ai/pull/37) open |
| H59 | Connector reliability (P1) | FESA-59 | Claude Opus 5.6 | fes/cloud/connector-reliability | the shared reliability helpers you create (new files) and docs/fes/cloud/connector-reliability.md | working | [#41](https://github.com/roopairs-labs/fes-ai/pull/41) open |
| H57 | First-party MCPs (P1) | FESA-60 | Claude Opus 5.6 | fes/cloud/first-party-mcp | packages/backend/tests/fes-mcp-contract/** (new) and docs/fes/cloud/first-party-mcps.md | working | [#17](https://github.com/roopairs-labs/fes-ai/pull/17) merged, [#28](https://github.com/roopairs-labs/fes-ai/pull/28) open, [#36](https://github.com/roopairs-labs/fes-ai/pull/36) open |
| H58 | Tool result rendering (P1) | FESA-61 | Claude Opus 5.6 | fes/cloud/tool-cards | the tool result card components in apps/v2 that you claim | working | [#42](https://github.com/roopairs-labs/fes-ai/pull/42) open |
| UX-A | One Integrations page (P1, David Dec 26) | FESA-62 | Claude Opus 5.6 | fes/cloud/integrations-page | apps/v2/app/(shell)/integrations/**, apps/v2/components/settings/connectors/**, apps/v2/components/settings/integrations/** except servers-card.tsx and mcp-server-form.tsx, and the connector registry it creates | working |  |
| UX-B | Store search in chat (P1, David Dec 26) | FESA-63 | Claude Opus 5.6 | fes/cloud/store-search | packages/backend/convex/storeSearch.ts, packages/backend/convex/procurement/catalog.ts, apps/v2/components/thread/store-search*, the store search chat tool and its cards | working |  |
| UX-C | Settings in plain words (P1, David Dec 26) | FESA-64 | Claude Opus 5.6 | fes/cloud/settings-cleanup | apps/v2/components/settings/** except the parts other slugs hold, the marketing menu, apps/v2/app/about/slots/**, apps/v2/components/slots/**, apps/v2/app/platinum/** | working |  |
| UX-D | Page walk (P1, David Dec 26) | FESA-65 | Claude Opus 5.6 | fes/cloud/page-walk | handoffs/page-walk/ and the unheld screens it claims | working |  |
| A1 | Repo map | FESA-2 | Claude Fable 5.2 | fes/cloud/repo-map | docs/fes/cloud/MAP.md | stopped |  |
| A3 | Branch census | FESA-6 | Claude Fable 5.2 | fes/cloud/branch-census | docs/fes/cloud/branch-census.md | stopped |  |
| E36 | Competitors | FESA-8 | Claude Opus 5.6 | fes/cloud/competitors | docs/fes/cloud/competitors.md | stopped |  |
| E37 | Monetization | FESA-11 | Claude Fable 5.2 | fes/cloud/monetization | docs/fes/cloud/monetization.md | stopped |  |
| E38 | Positioning | FESA-13 | Claude Opus 5.6 | fes/cloud/positioning | docs/fes/cloud/positioning.md | stopped |  |
| E39a | Connectors: Ecotrak | FESA-15 | Claude Fable 5.2 | fes/cloud/connector-ecotrak | docs/fes/cloud/connectors/ecotrak.md | stopped |  |
| E39b | Connectors: ServiceChannel | FESA-3 | Claude Opus 5.6 | fes/cloud/connector-servicechannel | docs/fes/cloud/connectors/servicechannel.md | stopped |  |
| E39c | Connectors: Makini | FESA-5 | Claude Fable 5.2 | fes/cloud/connector-makini | docs/fes/cloud/connectors/makini.md | stopped |  |
| E40 | FES AI and FES Directory | FESA-7 | Claude Opus 5.6 | fes/cloud/fes-ai-directory | docs/fes/cloud/fes-ai-and-directory.md | stopped |  |
| E41 | Coverage data | FESA-9 | Claude Fable 5.2 | fes/cloud/coverage-data | docs/fes/cloud/coverage-data-plan.md | stopped |  |
| E42 | Docs | FESA-10 | Claude Opus 5.6 | fes/cloud/dev-docs | docs/fes/cloud/dev-onboarding.md, docs/fes/cloud/runbooks/**, docs/fes/cloud/architecture.md | stopped |  |
| OPS | Board keeper | FESA-14 | Claude Opus 5.6 | fes/cloud/ops-board | nothing now; ops/** moved to release (FESA-53) | stopped |  |
| B5 | Onboarding chat | FESA-26 | Claude Fable 5.2 | fes/cloud/onboarding-chat | the onboarding chat files you create and claim (backend and apps/v2) | stopped |  |
| B8 | Email guests | FESA-37 | Claude Opus 5.6 | fes/cloud/email-guests | the guest invite files you create and claim (backend and apps/v2) | stopped |  |
| B9 | Admin read of private chats | FESA-41 | Claude Opus 5.6 | fes/cloud/admin-read | the admin-read and audit files you create and claim (backend and apps/v2) | stopped |  |
| C27 | Mobile | FESA-42 | Claude Fable 5.2 | fes/cloud/mobile | docs/fes/cloud/mobile-audit.md and the files you claim area by area | stopped |  |
| D34 | Persona and system prompt | FESA-35 | Claude Opus 5.6 | fes/cloud/persona | packages/backend/convex/prompts.ts and the prompt regression tests you create | stopped | [#3](https://github.com/roopairs-labs/fes-ai/pull/3) open, [#9](https://github.com/roopairs-labs/fes-ai/pull/9) open |
