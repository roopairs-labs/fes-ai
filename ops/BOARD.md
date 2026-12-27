# Board

Kept by the release owner (FESA-53) and updated with each release. Assignments come from the Captain's roster.

Last change: 2026-12-26 23:13 PT.

63 threads: 46 working, 17 stopped. PRs into `fes/cloud-integration`: 11 open, 10 merged, 0 closed.

## Releases to production

| Release | When (PT) | Included | main | Result |
|---|---|---|---|---|
| 1 | Dec 26, 22:54 | fes-ai#2 skill installs re-check the member seat | `23d5fce` | Live. Signed-out smoke test passed, nothing new against the baseline. Installing a skill while signed in was not checked in production. |
| 2 | Dec 26, 23:03 | fes-ai#8 free plan file cap uses the real file size; fes-ai#4 report on the Mac backup branches | `93ac2ae` | Live. Signed-out smoke test passed, nothing new against the baseline. Attaching a file while signed in was not checked in production. |
| 3 | Dec 26, 23:11 | fes-ai#15 a used invite link has a Sign in or Open FES AI button; fes-ai#7 integration installs re-check the member seat; fes-ai#10 browser tests in CI | `79bf350` | Live. Signed-out smoke test passed, nothing new against release 2. A real used invite link and installing an integration while signed in were not checked in production. |

## Threads

| # | Item | Thread | Model | Branch | Paths owned | Status | PR |
|---|---|---|---|---|---|---|---|
| A2 | Mac-only branches | FESA-4 | Claude Opus 5.6 | fes/cloud/mac-backup-reconcile | docs/fes/cloud/mac-backup-reconcile.md, plus the ports you claim (see below). | working since 06:40 UTC: port finished mac-backup work, small PRs | [#4](https://github.com/roopairs-labs/fes-ai/pull/4) merged, [#2](https://github.com/roopairs-labs/fes-ai/pull/2) merged |
| E43 | Beta feedback loop | FESA-12 | Claude Fable 5.2 | fes/cloud/beta-feedback | docs/fes/cloud/beta-feedback-loop.md | working: locked and incognito chats out of tracing (private until shipped) |  |
| B4-9 | lead: shared shapes | FESA-19 | Claude Opus 5.6 | fes/cloud/workspace-shapes | packages/backend/convex/schema.ts, packages/backend/convex/validators.ts, shared type files, docs/fes/cloud/workspaces-shapes.md | working: schema PR | [#24](https://github.com/roopairs-labs/fes-ai/pull/24) open |
| B4 | Workspaces | FESA-23 | Claude Opus 5.6 | fes/cloud/workspaces | packages/backend/convex/membership/** and the workspace screens in apps/v2 that you claim. | working: TOP: email invites, lead (server, email, Team list); fes-ai#5 in review | [#5](https://github.com/roopairs-labs/fes-ai/pull/5) open |
| B6 | Modules | FESA-29 | Claude Opus 5.6 | fes/cloud/modules | packages/backend/convex/workspaceModules/**, workspaceModules.ts, modulePreferences/**, modulePreferences.ts, and the sidebar and module UI in apps/v2 that you claim. | working: module gate test, registry, permission table |  |
| B7 | Chat sharing | FESA-33 | Claude Opus 5.6 | fes/cloud/chat-sharing | packages/backend/convex/sharing/**, packages/backend/convex/shareLinks.ts, and the share UI in apps/v2 that you claim. | working: edit check PR, then shared-chat copy matches the share page (private), then marked copies |  |
| B10 | Invite sign-up copy | FESA-44 | Claude Opus 5.6 | fes/cloud/invite-signup-copy | the files origin/fes/invite-signup-copy changes (claim them after reading the diff). | working: TOP: email invites, invited person's side | [#15](https://github.com/roopairs-labs/fes-ai/pull/15) merged |
| B11 | Diagrams in Safari | FESA-47 | Claude Opus 5.6 | fes/cloud/mermaid-safari | apps/v2/mermaid-runtime/** and the mermaid components in apps/v2 that you claim. | working since 06:40 UTC: Mermaid in WebKit | [#12](https://github.com/roopairs-labs/fes-ai/pull/12) merged, [#22](https://github.com/roopairs-labs/fes-ai/pull/22) open |
| B12 | Map | FESA-16 | Claude Opus 5.6 | fes/cloud/map | the map and result-list components in apps/v2 that you claim. | working since 06:40 UTC: map defects 1 to 4 | [#13](https://github.com/roopairs-labs/fes-ai/pull/13) merged |
| B13 | Manufacturer locator | FESA-20 | Claude Opus 5.6 | fes/cloud/locator | packages/connectors/**, packages/backend/convex/fes/locator* | working since 06:44 UTC: locator slice 1, sources that refuse us |  |
| B14 | Agents layer | FESA-24 | Claude Opus 5.6 | fes/cloud/agents | packages/backend/convex/agents.ts, packages/backend/convex/agentKit/**, packages/backend/convex/agentApprovals.ts, and the agents UI in apps/v2 that you claim. | working since 06:46 UTC: built-in playbooks open in agent chats | [#11](https://github.com/roopairs-labs/fes-ai/pull/11) open, [#16](https://github.com/roopairs-labs/fes-ai/pull/16) merged, [#20](https://github.com/roopairs-labs/fes-ai/pull/20) open |
| B15 | Bring your own key or plan | FESA-28 | Claude Opus 5.6 | fes/cloud/byok | packages/backend/convex/modelKeys/**, packages/backend/convex/modelKeys.test.ts, and the key settings UI in apps/v2 that you claim. | working: rejected model keys (holds inference/stream.ts) |  |
| B16 | Orders | FESA-32 | Claude Opus 5.6 | fes/cloud/orders | packages/backend/convex/procurement/**, packages/backend/convex/procurement.ts, and the orders UI in apps/v2 that you claim. | working: order corrections, approval filter |  |
| B17 | Service requests | FESA-36 | Claude Opus 5.6 | fes/cloud/service-requests | packages/backend/convex/serviceRequests/** and the service request UI in apps/v2 that you claim. | working: Requests screen closes after a lost seat, then two live gaps |  |
| B18 | Free-tier caps and metering | FESA-40 | Claude Opus 5.6 | fes/cloud/metering | packages/backend/convex/freeTier/**, packages/backend/convex/freeTier.test.ts, packages/backend/convex/usageLedger.ts, packages/backend/convex/messageLimits.ts, and the limit messages UI in apps/v2 that you claim. | working: account menu fix first (app review C1), then plan wording on home, Usage, Billing, pricing (C4) | [#18](https://github.com/roopairs-labs/fes-ai/pull/18) open |
| B19 | Integrations | FESA-43 | Claude Opus 5.6 | fes/cloud/integrations | packages/backend/convex/composio.ts, integrations.ts, integrationStore.ts, integrationScan.ts, packages/backend/convex/connectors/**, connect page in apps/v2 (claimed) | working since 06:40 UTC: store install re-checks the seat inside its write | [#7](https://github.com/roopairs-labs/fes-ai/pull/7) merged |
| B20 | Uploads | FESA-46 | Claude Opus 5.6 | fes/cloud/uploads | packages/backend/convex/uploads/** and the upload UI in apps/v2 that you claim. | working since 06:44 UTC: real file size check, composer upload fixes | [#8](https://github.com/roopairs-labs/fes-ai/pull/8) merged |
| C21 | Authorization review | FESA-17 | Claude Opus 5.6 | fes/cloud/authz-review | packages/backend/tests/authz/** (new) and your private notes under ~/.capy/artifacts/captain-fes-ai-captain/security/authz-review/. | working: authorization review + function inventory |  |
| C22 | Workspace isolation tests | FESA-21 | Claude Opus 5.6 | fes/cloud/isolation-tests | packages/backend/tests/isolation/** (new) | working: isolation suite |  |
| C23 | Prompt-injection and egress red team | FESA-25 | Claude Opus 5.6 | fes/cloud/redteam | packages/backend/tests/redteam/** (new) and your private notes under ~/.capy/artifacts/captain-fes-ai-captain/security/redteam/. | working: page reader links, then leads 2 to 6 |  |
| C24 | Browser tests | FESA-30 | Claude Opus 5.6 | fes/cloud/browser-tests | apps/v2/e2e/** (new), except subfolders other threads claim (apps/v2/e2e/mermaid/ is slug mermaid-safari's). | working: signed-in browser harness |  |
| C25 | Coverage gaps | FESA-34 | Claude Opus 5.6 | fes/cloud/coverage-gaps | new test files you create (name them *.coverage.test.ts beside the code they test) and docs/fes/cloud/coverage-gaps.md. | working: coverage gaps |  |
| C26 | Accessibility | FESA-39 | Claude Opus 5.6 | fes/cloud/a11y | docs/fes/cloud/a11y-audit.md and the files you claim area by area. | working: accessible sign-in, question form |  |
| C28 | Long-session hygiene and performance | FESA-45 | Claude Opus 5.6 | fes/cloud/perf-hygiene | docs/fes/cloud/perf-hygiene-audit.md and the files you claim area by area. | working: home page weight |  |
| C29 | Error handling | FESA-48 | Claude Opus 5.6 | fes/cloud/error-handling | docs/fes/cloud/error-handling-audit.md and the files you claim area by area. | working: error handling fixes | [#21](https://github.com/roopairs-labs/fes-ai/pull/21) open |
| C30 | Dependencies | FESA-18 | Claude Opus 5.6 | fes/cloud/dependencies | docs/fes/cloud/dependencies.md | working: Next 16.3.0 to 16.5.3 with sharp, then prosemirror-view |  |
| C31 | CI | FESA-22 | Claude Opus 5.6 | fes/cloud/ci | .github/workflows/ci.yml, every package.json, bun.lock, root tool config | working since 06:40 UTC: Playwright scaffold PR | [#10](https://github.com/roopairs-labs/fes-ai/pull/10) merged, [#23](https://github.com/roopairs-labs/fes-ai/pull/23) open |
| C32 | Cleanup | FESA-27 | Claude Opus 5.6 | fes/cloud/cleanup | docs/fes/cloud/cleanup-report.md and the files you claim area by area. | working: admin console build |  |
| D33 | Graded question set | FESA-31 | Claude Opus 5.6 | fes/cloud/question-set | packages/backend/tests/answer-quality/** (new) and docs/fes/cloud/answer-quality.md | working: graded question set |  |
| D35 | Tool-call behavior | FESA-38 | Claude Opus 5.6 | fes/cloud/tool-calls | packages/backend/convex/fes/** except fes/locator*, tool-call tests | working since 06:40 UTC: check tool arguments at run time, nearest-first ZIPs |  |
|  | Review desk | FESA-49 | Claude Opus 5.6 | none (reviews only) | review desk: even PRs not divisible by 4 | working: review desk |  |
|  | Review desk | FESA-50 | Claude Opus 5.6 | none (reviews only) | review desk: PRs with remainder 3 when divided by 4 | working: review desk |  |
|  | Review desk | FESA-51 | Claude Opus 5.6 | none (reviews only) | reviews of even PR numbers, any builder | working since 06:40 UTC: review desk, even PRs |  |
|  | Review desk | FESA-52 | Claude Opus 5.6 | none (reviews only) | reviews of odd PR numbers, any builder | working since 06:40 UTC: review desk, odd PRs |  |
| REL | Release owner | FESA-53 | Claude Opus 5.6 | fes/cloud-integration, main by PR | merges into fes/cloud-integration, releases to main, ops/** | working since 06:40 UTC: release owner |  |
| F48 | Sessions and the user mirror (P1) | FESA-54 | Claude Opus 5.6 | fes/cloud/clerk-sessions | packages/backend/convex/clerk.ts, packages/backend/convex/http.ts, the clerkUsers mirror code and the tests you create. | working since 06:51 UTC |  |
| F45 | Clerk capability audit (P1) | FESA-55 | Claude Opus 5.6 | fes/cloud/clerk-audit | docs/fes/cloud/clerk-audit.md and the files you claim for the no-regret implementations. | working: accounts audit against the SaaS rule, then Clerk capabilities |  |
| G49 | Schema and query review (P1) | FESA-56 | Claude Opus 5.6 | fes/cloud/schema-query-review | docs/fes/cloud/convex-review.md and the files you claim. | working since 06:51 UTC |  |
| G52 | Jobs and retries (P1) | FESA-57 | Claude Opus 5.6 | fes/cloud/jobs-retries | packages/backend/convex/crons.ts and the shared idempotency and retry helpers you create. | working since 06:51 UTC |  |
| H56 | Custom MCP servers (P1) | FESA-58 | Claude Opus 5.6 | fes/cloud/custom-mcp | packages/backend/convex/mcpServers.ts, packages/backend/convex/mcpOAuthFlow.ts, the add-your-own MCP UI in apps/v2 that you claim, and docs/fes/cloud/custom-mcp.md. | working since 06:51 UTC |  |
| H59 | Connector reliability (P1) | FESA-59 | Claude Opus 5.6 | fes/cloud/connector-reliability | the shared reliability helpers you create (new files) and docs/fes/cloud/connector-reliability.md | working since 06:51 UTC |  |
| H57 | First-party MCPs (P1) | FESA-60 | Claude Opus 5.6 | fes/cloud/first-party-mcp | packages/backend/tests/fes-mcp-contract/** (new) and docs/fes/cloud/first-party-mcps.md | working since 06:51 UTC | [#17](https://github.com/roopairs-labs/fes-ai/pull/17) merged |
| H58 | Tool result rendering (P1) | FESA-61 | Claude Opus 5.6 | fes/cloud/tool-cards | the tool result card components in apps/v2 that you claim. | working: tool result cards |  |
| UX-A | One Integrations page (P1, David Dec 26) | FESA-62 | Claude Opus 5.6 | fes/cloud/integrations-page | apps/v2/app/(shell)/integrations/**, apps/v2/components/settings/connectors/**, apps/v2/components/settings/integrations/** except servers-card.tsx and mcp-server-form.tsx, and the connector registry it creates | working since 07:09 UTC |  |
| UX-B | Store search in chat (P1, David Dec 26) | FESA-63 | Claude Opus 5.6 | fes/cloud/store-search | packages/backend/convex/storeSearch.ts, packages/backend/convex/procurement/catalog.ts, apps/v2/components/thread/store-search*, the store search chat tool and its cards | working since 07:09 UTC |  |
| UX-C | Settings in plain words (P1, David Dec 26) | FESA-64 | Claude Opus 5.6 | fes/cloud/settings-cleanup | apps/v2/components/settings/** except the parts other slugs hold, the marketing menu, apps/v2/app/about/slots/**, apps/v2/components/slots/**, apps/v2/app/platinum/** | working since 07:09 UTC |  |
| A1 | Repo map | FESA-2 | Claude Fable 5.2 | fes/cloud/repo-map | docs/fes/cloud/MAP.md | stopped 06:29 UTC (Claude usage limit); not resumed yet |  |
| A3 | Branch census | FESA-6 | Claude Fable 5.2 | fes/cloud/branch-census | docs/fes/cloud/branch-census.md | stopped 06:29 UTC (Claude usage limit); not resumed yet |  |
| E36 | Competitors | FESA-8 | Claude Opus 5.6 | fes/cloud/competitors | docs/fes/cloud/competitors.md | stopped, pushed 8eec2d3 |  |
| E37 | Monetization | FESA-11 | Claude Fable 5.2 | fes/cloud/monetization | docs/fes/cloud/monetization.md | stopped, pushed eabaafc |  |
| E38 | Positioning | FESA-13 | Claude Opus 5.6 | fes/cloud/positioning | docs/fes/cloud/positioning.md | stopped 06:29 UTC (Claude usage limit); not resumed yet |  |
| E39a | Connectors: Ecotrak | FESA-15 | Claude Fable 5.2 | fes/cloud/connector-ecotrak | docs/fes/cloud/connectors/ecotrak.md | stopped, pushed 0285de7 |  |
| E39b | Connectors: ServiceChannel | FESA-3 | Claude Opus 5.6 | fes/cloud/connector-servicechannel | docs/fes/cloud/connectors/servicechannel.md | stopped 06:29 UTC (Claude usage limit); not resumed yet |  |
| E39c | Connectors: Makini | FESA-5 | Claude Fable 5.2 | fes/cloud/connector-makini | docs/fes/cloud/connectors/makini.md | stopped 06:29 UTC (Claude usage limit); not resumed yet |  |
| E40 | FES AI and FES Directory | FESA-7 | Claude Opus 5.6 | fes/cloud/fes-ai-directory | docs/fes/cloud/fes-ai-and-directory.md | stopped 06:29 UTC (Claude usage limit); not resumed yet |  |
| E41 | Coverage data | FESA-9 | Claude Fable 5.2 | fes/cloud/coverage-data | docs/fes/cloud/coverage-data-plan.md | stopped 06:29 UTC (Claude usage limit); not resumed yet |  |
| E42 | Docs | FESA-10 | Claude Opus 5.6 | fes/cloud/dev-docs | docs/fes/cloud/dev-onboarding.md, docs/fes/cloud/runbooks/**, docs/fes/cloud/architecture.md | stopped 06:29 UTC (Claude usage limit); not resumed yet |  |
| OPS | Board keeper | FESA-14 | Claude Opus 5.6 | fes/cloud/ops-board | nothing now; ops/** moved to release (FESA-53) | archived 07:03 UTC |  |
| B5 | Onboarding chat | FESA-26 | Claude Fable 5.2 | fes/cloud/onboarding-chat | the onboarding chat files you create and claim (backend and apps/v2). | stopped 06:29 UTC (Claude usage limit); not resumed yet |  |
| B8 | Email guests | FESA-37 | Claude Opus 5.6 | fes/cloud/email-guests | the guest invite files you create and claim (backend and apps/v2). | stopped; push-only turn done or running |  |
| B9 | Admin read of private chats | FESA-41 | Claude Opus 5.6 | fes/cloud/admin-read | the admin-read and audit files you create and claim (backend and apps/v2). | stopped; push-only turn done or running |  |
| C27 | Mobile | FESA-42 | Claude Fable 5.2 | fes/cloud/mobile | docs/fes/cloud/mobile-audit.md and the files you claim area by area. | stopped 06:29 UTC (Claude usage limit); not resumed yet |  |
| D34 | Persona and system prompt | FESA-35 | Claude Opus 5.6 | fes/cloud/persona | packages/backend/convex/prompts.ts and the prompt regression tests you create. | slices done: fes-ai#3 and fes-ai#9 in review; free | [#3](https://github.com/roopairs-labs/fes-ai/pull/3) open, [#9](https://github.com/roopairs-labs/fes-ai/pull/9) open |
