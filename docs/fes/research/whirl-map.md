# Whirl codebase map for FES AI

Investigation only, no code changed. Paths are relative to the repo root. `BE` = `packages/backend/convex`, `V2` = `apps/v2`.

## 1. Minimal self-host

**Required (Convex env):** `CLERK_JWT_ISSUER_DOMAIN` (`BE/auth.config.ts:6`, `applicationID: "convex"`), `OPENROUTER_API_KEY` (preflight hard-fails without it, `BE/inference/stream.ts:362-366`), `SITE_URL` (defaults to `http://localhost:3000`, `BE/site.ts:13-21`). `CONVEX_SITE_URL` is built into Convex and used for OAuth callbacks (`BE/integrationStore.ts:447`, `BE/mcpOAuthFlow.ts:199`).
**Required (web, `V2/.env.example`):** `NEXT_PUBLIC_CONVEX_URL`, `NEXT_PUBLIC_CONVEX_SITE_URL` (locked chats), `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY`, `CLERK_SECRET_KEY`. `NEXT_PUBLIC_SITE_URL` is optional locally.
**Effectively required for us:** `MCP_ENCRYPTION_KEY` (32-byte base64, `BE/inference/crypto.ts:24-41`). Any integration with stored credentials throws without it.
**Optional:** `EXA_API_KEY`, `SUPERMEMORY_API_KEY`, `AUTUMN_SECRET_KEY`, `COMPOSIO_API_KEY`, `MEDIAN_KEY`/`MEDIAN_SUPPORT_SECRET`, `KIRKIFY_SECRET`, PostHog/Axiom/Braintrust, Resend, `CLERK_WEBHOOK_SECRET`, `VERCEL_WEBHOOK_SECRET`. I counted 28 distinct `process.env.*` names in BE and 19 in V2, which matches `docs/configuration.md`.

`BE/features.ts:11-17` reports only `billing`, `search` and `memory` flags. The client mirrors them in `V2/lib/deployment-features.ts`, and it assumes everything is on until the query returns.

**What happens without each service:**
- **Autumn:** `createBillingClient()` returns null, and `UNBILLED_PLAN_STATE = {isPaid:true}` (`BE/inference/billing.ts:564-572`), so everyone is "paid" and integrations stay on (`stream.ts:1857` gates MCP on `isPaid`). The catch: `<AutumnProvider>` is still always mounted (`V2/app/providers.tsx:58`), and the `@useautumn/convex` component is still registered (`BE/convex.config.ts:3,7`) with `secretKey: ""` (`BE/autumn.ts:7`). That is noise, not a crash.
- **Exa:** the search toggle hides.
- **Supermemory:** memory stays off.
- **Composio:** listings can't be installed, and the admin Extensions page throws (`BE/composio.ts:44-48`).
- **Median and Kirkify:** they hide or return 404.
- **Background jobs:** titles, compaction, suggestions and store categorization all need the OpenRouter key.

**Fully local:**
- **Convex: yes.** The installed CLI (convex 1.45) supports "Start without an account (run Convex locally)" and `CONVEX_AGENT_MODE=anonymous`. Crons and components run locally.
- **Local caveat 1, image attachments:** the model receives Convex storage URLs, not bytes (`billing.ts:378-391` forces `https?://` passthrough). OpenRouter can't fetch `127.0.0.1` URLs, so image attachments fail on a local backend.
- **Local caveat 2, MCP URLs:** `assertSafeFetchUrl` requires https and rejects loopback and private IPs (`BE/inference/urlSafety.ts`). A localhost FES Directory MCP server is blocked unless we add an env allowlist.
- **Clerk keyless: probably not as wired today.** `ClerkProvider` lives in a `"use client"` file (`V2/app/providers.tsx:3,76`). In `@clerk/nextjs` 7.5.18, keyless detection is in the server App Router provider (`dist/esm/app-router/server/keyless-provider.js`). `ConvexProviderWithClerk` also always asks for JWT template `"convex"` (convex `react-clerk/ConvexProviderWithClerk.js:34`), and that template can only be created in the Clerk dashboard. Realistic path: create a free Clerk dev instance once (about 2 minutes), add the Convex template, and use `pk_test`/`sk_test`. Making keyless work would mean moving `ClerkProvider` into `V2/app/layout.tsx` and still claiming the app to add the template.

## 2. Model layer

- **Tier catalog:** hardcoded `MODEL_IDS` (`BE/inference/billing.ts:9-15`: Auto=`openrouter/auto`, Fast=`gpt-5.4-nano`, Basic=`kimi-k2.6`, Max=`grok-4.5`, Image=`gpt-image-2`). Admins can override tiers or add custom models in the `models` table (`BE/schema.ts:669-708`, `BE/models.ts`, console `apps/console/src/pages/models/*`). The public list is `models.listEnabled` (`BE/models.ts:249`). Per-turn resolution is `streamModelConfigInternal` (`models.ts:834`), called at `stream.ts:~400`.
- **Client:** `V2/components/model-select.tsx` (762 lines), `V2/lib/model-catalog.ts`, `model-access.ts` (plan gating), `model-pref.ts`, `models.ts`, and `V2/components/settings/models-section.tsx`.
- **Key use:** `process.env.OPENROUTER_API_KEY` is read in 9 places: `stream.ts:362`, `lockedInference.ts:234`, `inference/titles.ts:100`, `compaction.ts:278`, `suggestions/generate.ts:205`, `storeCategorize.ts:151`, `transcription.ts:74`, `imageWorker.ts:69`, `kirkify.ts:319`. Every chat model is built by `createOpenRouterChatModel({apiKey, modelKey, overrideSlug})` (`billing.ts:357-392`, called at `stream.ts:591`).
- **Smallest BYOK (OpenRouter):**
  1. Add a table `userModelKeys {userId, provider, keyCipher, last4, createdAt}` with index `by_user_provider`.
  2. Add a mutation that encrypts the key with `encryptSecret`, and a settings card in `models-section.tsx` showing only `last4`.
  3. In `stream.ts` around 362, load and decrypt the user key with an internal query, falling back to the env key, and pass it to `createOpenRouterChatModel`.
  4. Do the same in `lockedInference.ts:234` and, optionally, titles and compaction.
  Slugs, cost metadata (`inference/turnUsage.ts:19` reads `providerMetadata.openrouter.usage.cost`) and reasoning options all stay valid. To reuse crypto, parameterize `importKey()` with an env name (for example `MODEL_KEY_ENCRYPTION_KEY`, falling back to `MCP_ENCRYPTION_KEY`). It already runs on Web Crypto in the default runtime.
- **Direct Anthropic/OpenAI** is a bigger change. It needs `@ai-sdk/anthropic`/`@ai-sdk/openai`, a slug-to-provider map, rewriting `REASONING_OFF_OPTIONS`/`providerOptions` (`stream.ts:2596`, which is OpenRouter-shaped), a new cost source (`turnUsage.ts`, `finalize.ts:176`), and a different zero-retention model for locked chats. Recommendation: ship OpenRouter BYOK first, then add direct providers behind a `createChatModel(provider, …)` factory.

## 3. Integrations

**Tables (`BE/schema.ts`):**
- `integrations` (745-860) is the store listing: `mcpUrl`, `authMode none|oauth|apiKey`, `authFields`, `tools[]`, `status pending|approved|denied`, and an optional `composio {slug, authConfigId, mcpServerId, noAuth}`.
- `mcpServers` (559-625) is the per-user install. It stores `url`, `headers[{key,valueCipher}]`, `oauth{…Cipher}`, `composio{connectedAccountId, connected}` and `integrationId`.
- Also `mcpOAuthFlows` (627) and `integrationScanFlows` (939).

**Publishing:** console `apps/console/src/pages/integrations/*` → `BE/integrations.ts` (`create:336`, `scanTools:253`, `reviewRequest:553`) → admin approval (`apps/console/src/pages/approvals/*`) → storefront `integrationStore.listStore:99` → `install:303`/`installInternal:331`.

**Hand-added servers:** `BE/mcpServers.ts` (`addServer:155`, `testConnection:331`).

**OAuth:** `BE/mcpOAuthFlow.ts` handles discovery, dynamic client registration and PKCE (`startOAuth:177`, callback `:323`). HTTP routes are in `BE/http.ts:41,49,58`.

**Composio already exists.** An admin picks toolkits (`composio.ts:addToolkit:385`, console `pages/extensions/*`), which creates an auth config, a single-toolkit MCP server and an approved listing. On install, the org `COMPOSIO_API_KEY` is stored encrypted as a header on each user's `mcpServers` row (`integrationStore.ts:382-387`). Per-user connect runs through `startComposioConnect:423` → `/composio/oauth/callback` (`:508`). Brief pillar 2 is mostly already built. Gaps:
- Copying the org key into each row makes key rotation painful.
- The catalog is admin-curated, not per-user.

**Gateway (`BE/inference/mcp.ts`):** the model sees only `mcp_list_tools`/`mcp_call_tool` (`:406-408`, `createMcpGatewayTools:428`). It uses a fetch-based Streamable-HTTP client (8 s timeout, 16k-character result cap, at most 40 tools). Servers resolve lazily through `resolveMcpServerConfigs` (`BE/inference/mcpResolve.ts:48`), wired at `stream.ts:1857-1896`. The rows come from `inference.ts:151-153`, filtered at `:186-196`.

**Settings UI:**
- `V2/components/settings/integrations/*` (`integrations-section.tsx`, `servers-card.tsx`, `mcp-server-form.tsx`, `connected-integrations-card.tsx`, `installed-row.tsx`)
- the store at `V2/components/integrations/*` (`integrations-view.tsx`, `install-modal.tsx`, `store-grid.tsx`)
- route `V2/app/(shell)/integrations/page.tsx`
- section list `V2/lib/settings-sections.ts:5-15`

**Where FES Directory plugs in (always on, no install), two options:**
- **(A) Native tools (recommended).** Add `searchListings`, `getCompany` and `checkCoverage` beside `getWeather` in the always-on tool map (`stream.ts:2227-2300`). Have them call the FES read-only MCP or HTTP API with a server-held token. The phases then carry structured results, the way weather does (see section 4). This avoids the paid gate, the https/SSRF guard, the 16k cap and the two-step discovery.
- **(B) Synthetic server.** Append a pseudo `StoredMcpServer` for FES Directory in `inference.ts` after line 196 (URL and token from env) so it rides the gateway. This is cheaper, but results come back as text only and the MCP phase stores no payload (`BE/validators.ts` mcp phase, about line 238: server, tool, ok and error only).

## 4. Tool-call UI

**Backend:** `phaseValidator` is a discriminated union on `kind` (`BE/validators.ts:178-400`). The kinds are thought, search, fetch, calc, weather, mcp, skill, history, integrationSuggestion, question, chart, document, html and image. The stream opens a pending phase on tool-input-start (the tool name to kind map is at `stream.ts:2696-2810`, for example `getWeather → weather` at `:2734`), then fills it from the tool's `onResult` (`persistWeather`, `stream.ts:762`). The turn-end sweep list is at `validators.ts:409-430`.

**Client:**
- `V2/lib/messages.ts:85` holds a hand-written `MessagePhase` mirror. It is not derived from the backend validator, so both must be edited.
- Compact activity rows: `V2/lib/phase-activity.ts:84-171` (labels and narration) and `V2/components/thread/phase-activity.tsx:61-83`/`phase-row.tsx`.
- Grouping: `V2/lib/message-render-plan.ts:76-100`.
- Rich cards: the switch in `V2/components/thread/phase-cards.tsx:55-130` (weather → `WeatherWidget`, chart, document, html, question, image).

There is no name-keyed registry. The registry is in effect "phase kind → `phase-cards.tsx` case". A rich renderer needs four things:
1. a new phase kind in `validators.ts` and `lib/messages.ts`;
2. a kind mapping in `stream.ts`;
3. a `persistX`;
4. a `case` in `phase-cards.tsx` plus a label in `lib/phase-activity.ts`.

`components/thread/weather/*` is the template to copy for `listings`, `company` and `coverageMap` cards. A small refactor would turn the `phase-cards.tsx` switch into a `Record<kind, Component>` map.

**Artifacts panel:** this is `V2/lib/artifact-panel.ts:10`, where `ArtifactPanelTarget = {kind:"document"} | {kind:"html"}`. Rendering is at `V2/components/thread/artifacts/artifact-panel.tsx:79-90`, mounted in `V2/components/chat-view.tsx:691`. A company profile fits cleanly: add `{kind:"company"; companyId}`, an `openCompanyPanel()`, and a third branch rendering a `CompanyProfilePanel` that reads from a Convex action or cached phase data. The panel already handles fullscreen and the mobile sheet.

## 5. Theming

**Tokens:**
- `V2/app/globals.css` (1017 lines) holds Tailwind v4 CSS vars: `:root` light at line 42, `@theme inline` at 145 (`--font-sans` 158, mono 162, `--color-*` mapping), `.dark` at 236, and `.platinum-page` at 339 (removable).
- `V2/app/accents.css` holds nine `html[data-accent]` palettes that re-ink `--primary`/`--ring`, mirrored by swatches in `V2/lib/accent.ts`. The background tint lives in `V2/app/tint.css` and `V2/lib/tint.ts`.
- Fonts: `V2/app/fonts.css` (self-hosted InterVariable) and the preload at `V2/app/layout.tsx:131`.
- Theme switch: `V2/lib/theme.ts`.
- The dark variant is class-based (`globals.css:16`).

For Cursor x Roopairs, replace the `:root`/`.dark` blocks, set a fixed default accent or drop the picker, and swap the fonts.

**Brand:**
- Names: `V2/lib/site.ts:8` (`SITE_NAME`, links at 29-37), `BE/site.ts:6` (`APP_NAME`, used for OpenRouter attribution) and the persona at `BE/prompts.ts:8-9` ("You are Whirl…").
- Assets: `V2/public/whirl*.svg|png`, `V2/app/icon.svg`, `V2/app/apple-icon.png`, `V2/app/manifest.ts`, `V2/components/whirl-logo.tsx`, `whirl-rings.tsx`, `anterra-logo.tsx`, `brand/*`, and the console's `whirl-mark.tsx`.

**"whirl" hits (case-insensitive lines / files):**

| Area | Lines | Files |
|---|---|---|
| v2 | 559 | 192 |
| legacy | 313 | 80 |
| backend | 152 | 57 |
| console | 49 | 22 |
| remotion | 27 | 12 |
| mobile | 21 | 9 |
| waitlist | 18 | 2 |
| docs | 18 | 4 |

In v2, 104 lines are `@whirl/backend` imports (keep the package name for now, or rename in one codemod). That leaves 266 lines with visible "Whirl" and 203 lowercase identifiers. Many of those are `whirl:` postMessage and protocol names in `lib/html-frame.ts` (45) and `artifact-runtime/index.tsx` (15), which must change in lockstep or stay as they are.

**Home and composer:**
- `V2/app/(shell)/page.tsx` (14 lines) → `V2/components/chat-view.tsx` (796; `HomeFooter` at 684).
- `V2/components/home-intro.tsx` (258, greeting plus suggestions), `V2/lib/greetings.ts`, `V2/lib/home-suggestions.ts`, `V2/components/suggestion-cards.tsx`, and backend `BE/suggestions/*` (LLM-generated suggestions; replace with static FES prompts).
- Composer: `V2/components/composer.tsx` (1054 lines), `chat-composer.tsx`, `composer-*.tsx`, `attach-menu.tsx`.

## 6. Dead weight

| Item | Files | Entanglement |
|---|---|---|
| waitlist, remotion apps | `apps/waitlist` (15), `apps/remotion` (41) | None (0 backend imports). Delete the folders and the root scripts. |
| legacy app | `apps/legacy` (267) | 5 backend imports. v2 cites it only in comments. Delete it (it is outside CI). |
| mobile | `apps/mobile` (56) | 1 backend import. Delete it. |
| Kirkify | `V2/app/kirkify`, `V2/app/api/kirkify`, `V2/components/kirkify`, `V2/lib/kirkify`, `BE/kirkify*`, schema tables `kirkifyQuota`/`kirkifyRuns` (1014-1030), `crons.ts:64-67`, sitemap, marketing-nav, `instrumentation-client.ts` (botid) | Low. About 27 files with clean seams. |
| Support agent (Median) | `V2/median.config.ts`, `V2/app/api/median/*`, `V2/components/support`, `V2/lib/support.ts`, `lib/median-backend.ts`, `BE/support/*` (9), `BE/deployment.ts:79+`, the layout import | Low to medium. Remove the layout hook and the deploy-hook re-read. |
| Slots and perks, Platinum | `V2/components/slots`, `about/slots`, `BE/slots*`, `slotRewards/Codes/Actions`, `platinum*` (33 files), schema `platinumConfig/Interest` | Medium. They touch `home-intro.tsx`, `model-access.ts`, usage cards, `stream.ts` and `chart.ts`. |
| Billing (Autumn) | `BE/inference/billing.ts` (755, which also hosts `MODEL_IDS` and `createOpenRouterChatModel`, so keep those), `BE/autumn.ts`, `usageLedger.ts`, `serverLoad.ts`, `convex.config.ts`, 34 BE files, 28 V2 files (`providers.tsx` `AutumnBridge`, `settings/billing-section`, `usage-card`, `extra-usage`, `pricing`, `plan-badge`, `lib/plan*`) | **High.** `isPaid` is threaded through the stream, composer gates and model access. Phase 1: leave the key unset, which already disables it. Phase 2: remove the UI. Phase 3: move `MODEL_IDS` and the factory out and delete the rest. |
| Marketing/about/pricing | `V2/app/about`, `pricing`, `platinum`, `components/marketing`, `open-source` | Low. |

## 7. Commands and timings (measured 2026-12-22)

- `bun install`: 20.3 s, 1952 packages. `node_modules` is **2.8 GB** (isolated layout under `node_modules/.bun`). Disk had 32 GB free before and 29 GB after. Removing the extra apps should shrink it.
- Backend typecheck: `bun run typecheck` (`tsc -p convex`, TypeScript 7 native) in 1.4 s, clean.
- Backend tests: `bun test tests convex/lockedPolicy.test.ts` ran 67 tests, all passing, in 0.3 s. `bun run test:slots` (vitest) ran 66 tests, all passing, in 1.1 s.
- Web typecheck: `bunx next typegen && bunx tsc --noEmit` (TypeScript 5.9.3) in about 12 s, clean.
- Web lint: `bun run lint` (12 s) **already fails on the base: 198 errors, 1971 warnings.** 63 errors come from the committed generated `V2/public/artifact-runtime.js`; most of the rest are in `components/integrations/install-modal.tsx` and `skill-install-modal.tsx`. Lint is not in CI (`.github/workflows/ci.yml` runs install, backend typecheck, tests and web typecheck only).
- No E2E suite. Do not run the dev server (repo rule, `CLAUDE.md`).

## Top 10 files to touch (ranked)

1. `BE/inference/stream.ts`: FES native tools, BYOK key selection, phase kind mapping and persisters.
2. `BE/validators.ts` + `V2/lib/messages.ts`: new `listings`/`company`/`coverage` phase kinds, kept in sync.
3. `V2/components/thread/phase-cards.tsx` (+ new `components/thread/fes/*`, + `lib/phase-activity.ts` labels): listing cards, map and coverage.
4. `V2/lib/artifact-panel.ts` + `components/thread/artifacts/artifact-panel.tsx`: company profile panel.
5. `BE/prompts.ts`: FES persona, honest-label rules, no-guessing rules.
6. `BE/schema.ts` (+ new `BE/modelKeys.ts`, `inference/crypto.ts` key parameter): encrypted per-user model keys.
7. `BE/inference/billing.ts`: split out `MODEL_IDS`/`createOpenRouterChatModel` and set FES default tiers.
8. `V2/app/globals.css` + `accents.css` + `fonts.css`: Cursor x Roopairs tokens.
9. `V2/components/home-intro.tsx` + `chat-view.tsx` + `lib/home-suggestions.ts`: FES empty state and prompts.
10. `V2/lib/site.ts` + `BE/site.ts` + `V2/app/providers.tsx`: brand, links, and removing `AutumnBridge`.

## Risks

- **`stream.ts` is 3370 lines and is the hot path for every change.** Keep FES tools in their own module and touch `stream.ts` only to register them.
- **The client phase type is a hand-kept mirror.** A drift between `lib/messages.ts` and `validators.ts` typechecks clean but renders nothing.
- **The SSRF guard blocks local or http MCP.** It is a deliberate security control, so do not loosen it globally; use native tools or an exact env allowlist.
- **Org secrets in rows.** The Composio org key is copied encrypted into every user row, and `MCP_ENCRYPTION_KEY` rotation logs everyone out. Use a separate key for model keys.
- **Model tool limits.** `parallelToolCalls:false` and the 30-call runaway limit (`toolPolicy.ts`) cap multi-search flows; size FES tools to return batched results.
- **Local dev limits.** On a local Convex backend, image attachments break and Clerk still needs one dashboard step.
- **Lint is already red on the base.** Don't gate on `bun run lint` without fixing or ignoring `public/artifact-runtime.js` first.
- **MIT notice.** `LICENSE` must stay when rebranding; `README.md` and `brand/README.md` carry Whirl attribution.
