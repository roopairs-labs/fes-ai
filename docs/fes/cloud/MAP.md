# FES AI repo map

Read this file before you build. It says how the parts fit, where each feature lives, which branches touch it, and how to run CI on your machine.

- Checked against `fes/cloud-integration` at `e0aac3d` on 2026-12-27.
- Owner: slug `repo-map` (thread FESA-2). Tell the owner when a path here goes stale.
- **Draft 1.** The CI section is measured. The feature rows come from a first read and are being verified file by file. A second draft replaces this one shortly.

## How the parts fit

```mermaid
flowchart LR
  subgraph repo["This repo (Bun workspaces)"]
    V2["apps/v2<br/>Next.js 16 web app (production)"]
    BE["packages/backend/convex<br/>Convex: schema, functions, chat pipeline"]
    CON["packages/connectors<br/>@fes/connectors: manufacturer locators"]
    CONSOLE["apps/console<br/>admin console (Vite)"]
  end
  V2 <-->|"Convex client + Clerk JWT"| BE
  CONSOLE --> BE
  BE -->|"imports"| CON
  BE -->|"MCP JSON-RPC over HTTPS"| FES["fes.directory /mcp/fes<br/>8 read-only tools"]
  CON -->|"polite HTTP, robots.txt first"| OEM["Manufacturer locators, CFESA"]
  BE -->|"REST v3.1 sessions"| COMPOSIO["Composio<br/>Gmail, QuickBooks and more"]
  BE --> OR["OpenRouter<br/>deployment key or the user's own key"]
  BE --> ZINC["Zinc<br/>orders, sandbox only in this run"]
  BE --> MCP["MCP servers a user adds"]
  CLERK["Clerk"] -->|"webhook: user mirror"| BE
```

- The chat is the home screen. A turn runs in `packages/backend/convex/inference/stream.ts` (3,765 lines). Tools save structured results as message phases. The web app renders one card per phase kind.
- FES Directory data is never copied into Convex. Native tools in `packages/backend/convex/fes/` call the `fes.directory` MCP endpoint named by `FES_DIRECTORY_MCP_URL`.
- The backend package is still named `@whirl/backend`. The repo is a fork of Whirl. `README.md`, `docs/architecture.md`, and `docs/self-hosting.md` describe upstream Whirl. `docs/fes/` describes FES AI.

### Names that mislead

| Name | What it is |
|---|---|
| `packages/connectors` | Manufacturer locator connectors (public pages). No Composio code. |
| `packages/backend/convex/connectors/` | The Composio layer (catalog, connect flow, webhooks). No locator code. |
| `packages/backend/convex/fes/locator*.ts` | The chat tool `manufacturer_locator` that calls `packages/connectors`. |
| "Connectors" in Settings | Composio apps. "Integrations" is the older store plus MCP servers a user adds. |
| `apps/v2/proxy.ts` | The Next.js 16 request proxy (what earlier versions called middleware). |

## Where each feature lives

UI paths are under `apps/v2/`. Backend paths are under `packages/backend/convex/`. `tests/` means `packages/backend/tests/`.

| Feature | UI (`apps/v2/`) | Backend (`packages/backend/convex/`) | Tests and docs |
|---|---|---|---|
| Workspaces and membership | `app/(shell)/team/`, `app/invite/[token]/`, `app/(shell)/request-access/`, `components/team/`, `components/shell-gate.tsx`, `lib/team-api.ts` | `membership/` (`membership/guard.ts` holds the guarded `query`, `mutation`, `action` builders), `clerk.ts` | `membership/*.test.ts`, `tests/membershipCoverage.test.ts`, `docs/fes/workspaces-sharing-onboarding.md` |
| Chat | `components/chat-view.tsx`, `components/composer.tsx`, `components/thread/`, `lib/messages.ts`, `lib/assistant-stream.ts` | `messages.ts`, `turns.ts`, `threads.ts`, `inference.ts`, `inference/stream.ts`, `http.ts` (`/assistant-stream`) | `chat/*.test.ts`, `tests/turn*.test.ts`, `docs/architecture.md` |
| Sharing | `app/share/[shareId]/`, `components/share/`, `components/thread/thread-share.tsx`, `lib/share.ts` | `sharing/`, `shareLinks.ts` | `sharing/*.test.ts`, `tests/threadAccessCoverage.test.ts`, `docs/fes/workspaces-sharing-onboarding.md` |
| Modules | `components/workspace-module-page.tsx`, `components/module-setup/`, `components/settings/sidebar-modules-card.tsx`, `lib/workspace-modules.ts`, `lib/module-preferences.ts` | `workspaceModules.ts`, `workspaceModules/`, `modulePreferences.ts`, `modulePreferences/` | `workspaceModules/*.test.ts`, `modulePreferences/*.test.ts` |
| Orders and procurement | `app/(shell)/orders/`, `components/orders/`, `components/thread/purchase-request*.tsx`, `components/thread/store-search*.tsx` | `procurement.ts`, `procurement/` | `procurement/*.test.ts`, `tests/zinc.test.ts`, `tests/zincSandbox.test.ts`, `docs/fes/zinc-integration.md` |
| Service requests | `app/(shell)/requests/`, `components/requests/` | `serviceRequests/` | `serviceRequests/requests.test.ts`, `tests/serviceRequestRules.test.ts` |
| Uploads | `components/composer-attachments.tsx`, `components/attach-menu.tsx`, `lib/use-attachments.ts`, `lib/upload-errors.ts` | `uploads/`, `inference/attachments.ts`, `http.ts` (`/uploads/file`, `/sharing/attachment`) | `uploads/ownership.test.ts`, `chat/sendAttachmentUrls.test.ts` |
| Agents | `app/(shell)/agents/`, `components/agents/`, `components/thread/approval-card.tsx`, `lib/agents.ts` | `agents.ts`, `agentApprovals.ts`, `agentKit/`, `inference/chatApprovalGate.ts` | `agentKit/*.test.ts`, `tests/agentPolicy.test.ts`, `tests/agentGate.test.ts` |
| Model keys | `components/settings/model-key-card.tsx`, `components/settings/models-section.tsx`, `lib/model-key.ts` | `modelKeys/`, `inference/crypto.ts` | `modelKeys.test.ts`, `docs/fes/research/model-access-and-money.md` |
| Free tier and metering | `components/free-tier-note.tsx`, `components/usage-meter.tsx`, `lib/free-tier.ts`, `lib/use-free-tier.ts` | `freeTier/`, `usageLedger.ts`, `messageLimits.ts` | `freeTier.test.ts`, `tests/freeTierPolicy.test.ts`, `membership/freeTierRefusal.test.ts` |
| Integrations and Composio | `app/connect/`, `app/connectors/verify/`, `app/(shell)/integrations/`, `components/settings/connectors/`, `components/settings/integrations/`, `components/integrations/` | `connectors/`, `composio.ts`, `integrations.ts`, `integrationStore.ts`, `mcpServers.ts`, `mcpOAuthFlow.ts`, `inference/mcp.ts` | `connectors/*.test.ts`, `tests/mcp*.test.ts`, `docs/fes/connectors-config.md`, `docs/fes/research/composio.md` |
| Connectors and locators | `components/thread/fes/locator-results.tsx` | `fes/locator.ts`, `fes/locatorConfig.ts`, `fes/locatorStore.ts`, plus the package `packages/connectors/src/` | `packages/connectors/test/`, `tests/locator.test.ts`, `packages/connectors/README.md`, `docs/fes/research/locator-terms-2026-12-23.md` |
| Map | `components/thread/fes/map/`, `lib/fes-map-selection.ts`, `lib/fes-locations.ts` | Coordinates arrive in FES tool results (`fes/schemas.ts`) | `components/thread/fes/map/map.test.tsx` |
| Mermaid and artifacts | `components/thread/mermaid-diagram.tsx`, `app/mermaid-frame/`, `mermaid-runtime/`, `lib/mermaid-*.ts`, `components/thread/artifacts/`, `app/artifact-frame/`, `artifact-runtime/`, `lib/html-frame.ts` | `documents.ts`, `html.ts`, `inference/documents.ts`, `inference/html.ts`, `inference/chart.ts` | `lib/mermaid-*.test.ts`, `tests/documents.test.ts`, `tests/chart.test.ts` |
| Prompts and FES tools | `components/thread/fes/` (`components/thread/fes/renderers.tsx` maps phase kind to card), `lib/phase-kinds.ts`, `lib/fes-activity.ts` | `prompts.ts`, `builtinSkills/`, `fes/tools.ts`, `fes/client.ts`, `fes/schemas.ts`, `fes/phases.ts` | `tests/prompts.test.ts`, `tests/qaPromptRules.test.ts`, `tests/fes.test.ts`, `fes/*.test.ts`, `docs/fes/fes-mcp-contract.json`, `docs/fes/mcp-transcripts/` |

Tables: most live in `packages/backend/convex/schema.ts`. Newer features define theirs in `<feature>/tables.ts` and `schema.ts` spreads them in.

## Branches

**62 of the 68 `fes/*` branches are already in `fes/cloud-integration`.** Their tips are ancestors of it, so there is nothing to port. Do not rebase or re-merge them. Only the branches in the Unmerged column carry commits that the integration branch does not have.

| Feature | Already in the integration branch | Unmerged |
|---|---|---|
| Workspaces and membership | `fes/access-gaps-2`, `fes/beta-followups`, `fes/invite-signup-copy`, `fes/team-remove-busy` | `fes/team-beta-core` (2 commits), `fes/team-beta-ui` (7) |
| Chat | `fes/chat-egress`, `fes/chat-egress-2`, `fes/chat-followups`, `fes/chat-hardening`, `fes/chat-inputs`, `fes/chat-inputs-2`, `fes/chat-polish`, `fes/chat-polish-web`, `fes/chat-send-safety`, `fes/locked-blank-prompt`, `fes/paginate-lists` | `mac-backup/chat-inputs`, `mac-backup/chat-inputs-2`, `mac-backup/locked-blank-prompt` |
| Sharing | `fes/workspace-sharing-next` | `fes/workspace-sharing` (12) |
| Modules | none | `mac-backup/workspace-module-access`, `mac-backup/module-access-editor`, `mac-backup/member-module-ui`, `mac-backup/module-preferences`, `mac-backup/chat-onboarding` |
| Orders and procurement | `fes/orders-hardening`, `fes/retry-cleanup` | `fes/retry-back` (1), `mac-backup/order-uncertain`, `mac-backup/orders-recovery-list`, `mac-backup/form-account-scope` |
| Service requests | `fes/nearby-request-brand`, `fes/request-prefill-equipment` | `mac-backup/service-form`, `mac-backup/service-guard`, `mac-backup/service-log-pages`, `mac-backup/service-request-retry` |
| Uploads | `fes/upload-lifecycle`, `fes/upload-limits`, `fes/upload-ownership-next` | `fes/upload-ownership` (13), `fes/upload-lifecycle-rollback` (1, **never merge**), `wip/upload-limits-wip-backup` |
| Agents | `fes/agents`, `fes/agents-security`, `fes/plain-chat-approvals`, `fes/fm-skills` | none |
| Model keys | `fes/byok` | none |
| Free tier and metering | `fes/free-cap` | none |
| Integrations and Composio | `fes/composio`, `fes/composio-followups`, `fes/composio-pinning`, `fes/composio-session-config`, `fes/connect-page`, `fes/connector-server-cap`, `fes/integrations-empty`, `fes/mcp-hardening`, `fes/mcp-egress-hardening`, `fes/oauth-listener-origin`, `fes/fm-software` | `mac-backup/composio-pinning-backup`, `mac-backup/composio-session-config`, `mac-backup/connector-server-cap`, `mac-backup/oauth-listener-origin`, `mac-backup/skill-install-recheck` |
| Connectors and locators | `fes/connectors`, `fes/connectors-wired`, `fes/more-locators` | none |
| Map | `fes/map`, `fes/next` | none |
| Mermaid and artifacts | `fes/mermaid-sandbox`, `fes/mermaid-cap-drop`, `fes/mermaid-newtab-dark` | none |
| Prompts and FES tools | `fes/data-tools`, `fes/prompt-request-prefill`, `fes/qa-fixes` | none |
| Whole-repo trains | `fes/brand`, `fes/cicd`, `fes/convex-1-52`, `fes/core-next`, `fes/integration`, `fes/launch-prep`, `fes/positioning`, `fes/release-1`, `fes/release-2`, `fes/release-3`, `fes/safety-fixes` | none |

The 23 `mac-backup/*` branches belong to slug `mac-backup-reconcile` (FESA-4). The full branch report belongs to slug `branch-census` (FESA-6). To list the state of every branch yourself:

```sh
git fetch --unshallow origin   # Capy machines start with a shallow clone of one branch
for b in $(git for-each-ref --format='%(refname:short)' refs/remotes/origin); do
	echo "$(git rev-list --count origin/fes/cloud-integration..$b) $b"
done | sort -n   # 0 means the branch is already in the integration branch
```

## Run the CI steps on your machine

`.github/workflows/ci.yml` has two jobs: `check` and `secrets-scan`. Every command below ran on a Capy large machine (4 CPU, 16 GB) at `e0aac3d` and passed. The whole list takes about 65 seconds.

```sh
# from the repo root
bun install --frozen-lockfile
(cd apps/v2 && bunx next typegen && bunx tsc --noEmit)
(cd packages/backend && bunx tsc -p convex --noEmit)
(cd packages/connectors && bunx tsc -p . --noEmit)
(cd apps/v2 && bun test)
(cd packages/backend && bun test tests convex/lockedPolicy.test.ts && bunx vitest run)
(cd packages/backend && FES_ACCESS_MODE=invite_only bunx vitest run convex/membership convex/procurement convex/serviceRequests)
(cd packages/connectors && bun test)
gitleaks detect --no-banner --redact --verbose
```

| CI step | Directory | Command | Time | Result |
|---|---|---|---|---|
| Install Bun | any | `curl -fsSL https://bun.sh/install \| bash -s "bun-v1.4.5"` | 3.5 s | Installs to `~/.bun/bin` |
| Install dependencies | repo root | `bun install --frozen-lockfile` | under 1 s warm | 1,310 packages, no changes |
| Typecheck web app | `apps/v2` | `bunx next typegen` then `bunx tsc --noEmit` | 0.3 s + 20.0 s | clean |
| Typecheck backend | `packages/backend` | `bunx tsc -p convex --noEmit` | 3.5 s | clean |
| Typecheck connectors | `packages/connectors` | `bunx tsc -p . --noEmit` | 0.4 s | clean |
| Test web app | `apps/v2` | `bun test` | 4.7 s | 1,086 pass in 81 files |
| Test backend | `packages/backend` | `bun test tests convex/lockedPolicy.test.ts` | 1.3 s | 487 pass, 2 skip in 46 files |
| Test backend | `packages/backend` | `bunx vitest run` | 19.5 s | 999 pass, 1 skip in 46 files |
| Test private workspace flows | `packages/backend` | `FES_ACCESS_MODE=invite_only bunx vitest run convex/membership convex/procurement convex/serviceRequests` | 11.1 s | 412 pass in 23 files |
| Test connectors | `packages/connectors` | `bun test` | 0.3 s | 78 pass in 7 files |
| Install gitleaks | any | See the block below | 0.3 s | checksum OK |
| Scan git history for secrets | repo root | `gitleaks detect --no-banner --redact --verbose` | 1.2 s | 379 commits, no leaks |

Install gitleaks 8.30.1 the way CI does. Capy machines do not ship it.

```sh
v=8.30.1; t="gitleaks_${v}_linux_x64.tar.gz"; base="https://github.com/gitleaks/gitleaks/releases/download/v${v}"
cd "$(mktemp -d)" && curl -fsSLO "$base/$t" && curl -fsSLO "$base/gitleaks_${v}_checksums.txt"
grep " $t\$" "gitleaks_${v}_checksums.txt" | sha256sum -c - && tar -xzf "$t" gitleaks && sudo mv gitleaks /usr/local/bin/gitleaks
```

### Gotchas

- **Bun version.** CI pins Bun 1.4.5. Capy machines ship 1.4.4 at `/usr/local/bin/bun`. The CI install command puts 1.4.5 in `~/.bun/bin`, which is not on `PATH`. Run `export PATH="$HOME/.bun/bin:$PATH"` in each shell to use it.
- **Shallow clone.** A Capy machine starts with a shallow clone of one branch. Run `git fetch --unshallow origin` before the gitleaks scan and before any branch comparison. CI scans full history.
- **Run `tsc` inside the package.** The web app uses TypeScript 5 and the backend uses TypeScript 7. `bunx tsc` from the repo root picks the wrong one.
- **`bunx next typegen` comes first.** `next-env.d.ts` and the route types are generated, not committed.
- **Two backend test runners.** `bun test` runs `packages/backend/tests/`. Vitest runs the `convex/**/*.test.ts` files that `packages/backend/vitest.config.ts` lists in `include`. A test in a new `convex/<folder>/` runs nowhere until that list names the folder.
- **Access mode.** Vitest runs in `public` mode by default. The private-flows step runs three folders again in `invite_only` mode. Tests in `membership`, `procurement`, and `serviceRequests` must pass in both modes.
- **Lint is not in CI.**
- **Never run the dev server** (repo rule in `CLAUDE.md`). Never run `convex deploy`. A push to `main` deploys to production: `.github/workflows/deploy.yml` runs after CI passes on `main`, and the Vercel build deploys Convex with the web app.

## Files with one owner

Ask the owner. Do not edit these yourself. The registry is `~/.capy/artifacts/captain-fes-ai-captain/board/OWNERS.md`.

| File | Owner slug |
|---|---|
| `packages/backend/convex/schema.ts`, `packages/backend/convex/validators.ts`, shared types | `workspace-shapes` |
| every `package.json`, `bun.lock`, `.github/workflows/ci.yml` | `ci` |
| `ops/**` | `ops-board` |
| `.github/workflows/deploy*.yml` | nobody edits them |
