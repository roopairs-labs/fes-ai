# FES AI env manifest

Every environment variable the web app (`apps/v2`) and the Convex backend
(`packages/backend`) read, built from `grep process.env` across both, the two
`.env.example` files and `docs/configuration.md`. No real values live here.
Real values live in the vault and in each service's dashboard.

Where:

- **Vercel**: the `fes-ai` project in the Roopairs team. Set per environment
  (Production, Preview, Development). `NEXT_PUBLIC_*` values are baked into
  the browser bundle at build time, so a change needs a redeploy.
- **Convex**: the deployment's own env (`bunx convex env set --prod NAME value`
  from `packages/backend`, or the Convex dashboard). Never in a file.
- **Local**: `apps/v2/.env.local` or `packages/backend/.env.local`, git-ignored.

Dev value source means the local Mac setup today (local anonymous Convex,
Clerk dev instance `absolute-lion-6760`, keys in `~/.config/fes-ai/` and the
vault). Prod value source is where the launch gets it.

## Never set in production

| Variable | Why | What stops it |
|---|---|---|
| `FES_DEMO_USER_ID` | Signs every visitor in as one shared Clerk user. Everyone would see everyone's chats | `apps/v2/lib/demo-mode.ts`: the build fails in `next.config.ts` when it is set with `NODE_ENV=production` and `VERCEL_ENV=production`; `/try` and the signed-out redirect in `proxy.ts` also stay off there at runtime |
| `DEV_ALLOWED_ORIGINS` | Dev server only | Ignored by `next start`, but keep it out of Vercel |
| `CHECK_ORIGIN`, `CHROME_PATH`, `SHOT_PORT_OFFSET` | Local QA scripts in `apps/v2/scripts/` | Never read by the app |
| `CONVEX_DEPLOYMENT` | Tells the local CLI which dev deployment to push to | Production deploys use `CONVEX_DEPLOY_KEY` instead |
| `WHIRL_SITE_URL`, `APP_ORIGIN`, `CLIENT_ORIGIN` | Legacy aliases of `SITE_URL` (`convex/site.ts`) | Set `SITE_URL` only |
| `AUTUMN_SECRET_KEY` | Billing is off for FES AI (ARCHITECTURE decision 8). Setting it turns on Autumn gates and the pricing UI | Leave unset unless billing is chosen on purpose |

Also: never set `FES_DEMO_USER_ID` on a Vercel **Preview** that uses the
production Clerk keys. Previews get Clerk dev keys (see LAUNCH.md step 3).

## Web app (Vercel)

| Variable | Req | Dev value source | Prod value source |
|---|---|---|---|
| `NEXT_PUBLIC_CONVEX_URL` | Required | `packages/backend/.env.local` after `convex dev` (today the tunnel host) | Filled in by `convex deploy --cmd-url-env-var-name` during the Vercel build (`scripts/vercel-build.sh`). Also set it in Vercel Production to the prod `.convex.cloud` URL as a fallback |
| `NEXT_PUBLIC_CONVEX_SITE_URL` | Required | Same file (the `.convex.site` URL) | Convex dashboard, prod deployment: `https://<prod-name>.convex.site` |
| `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY` | Required | Clerk dev instance (`pk_test_`), `~/.config/fes-ai/clerk.env` | Clerk production instance, API keys (`pk_live_`) |
| `CLERK_SECRET_KEY` | Required, secret | Clerk dev instance (`sk_test_`) | Clerk production instance (`sk_live_`). Mark Sensitive in Vercel |
| `NEXT_PUBLIC_SITE_URL` | Required | `http://localhost:3000` or the tunnel host | `https://ai.fes.directory`. Falls back to `VERCEL_PROJECT_PRODUCTION_URL`, but set it explicitly |
| `CONVEX_DEPLOY_KEY` | Required for Production builds, secret | Not used locally | Convex dashboard, prod deployment, Settings, Deploy keys. Vercel **Production only**. Do not also add it to GitHub secrets (one deployer) |
| `NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN` | Optional | Unset | PostHog project token (public ingest key) if analytics are wanted |
| `NEXT_PUBLIC_POSTHOG_HOST` | Optional | Unset | `https://us.i.posthog.com` with the token above |
| `AXIOM_TOKEN` | Optional, secret | Unset | Axiom ingest token, server-only (browser vitals go through `/api/axiom`) |
| `AXIOM_DATASET` | Optional | Unset | Axiom dataset name, for example `fes-ai-web` |
| `FES_DEMO_USER_ID` | Never in Production | Clerk dev user id of the shared test user | **Do not set.** Preview only, and only with Clerk dev keys |
| `GIT_COMMIT_SHA` | Optional | Unset | Not needed on Vercel (`VERCEL_GIT_COMMIT_SHA` is used) |

Provided by the platform, do not set: `NODE_ENV`, `VERCEL_ENV`,
`VERCEL_GIT_COMMIT_SHA`, `VERCEL_DEPLOYMENT_ID`,
`VERCEL_PROJECT_PRODUCTION_URL`. Derived in `next.config.ts`, do not set:
`NEXT_PUBLIC_APP_VERSION`, `NEXT_PUBLIC_APP_ENV`.

## Backend (Convex)

| Variable | Req | Dev value source | Prod value source |
|---|---|---|---|
| `CLERK_JWT_ISSUER_DOMAIN` | Required | `https://absolute-lion-6760.clerk.accounts.dev` | Clerk production Frontend API URL, `https://clerk.ai.fes.directory` |
| `MODEL_KEY_ENCRYPTION_KEY` | Required, secret | `~/.config/fes-ai/generated.env` | New: `openssl rand -base64 32`. Never reuse the dev key. Store in vault. Rotating it wipes every saved user key |
| `SITE_URL` | Required | `https://fes-ai.roopairs.dev` today | `https://ai.fes.directory` |
| `FES_DIRECTORY_MCP_URL` | Required for FES search | `http://127.0.0.1:5291/...` (local fes-app) | `https://fes.directory/mcp/fes` once fes-app ships the read-only endpoint |
| `FES_DATA_ENABLED` | Leave unset | Unset | Unset until the FES Data service is live. Exactly `on` gives chat its machine, part, manual and offer tools; anything else gives none |
| `FES_DATA_URL` | Only with `FES_DATA_ENABLED` | Unset | The service's base address, `https` only (`http` is allowed on this machine alone) |
| `FES_DATA_KEY` | Only with `FES_DATA_ENABLED`, secret | Unset | The key the service issues. Server-only |
| `FES_DIRECTORY_MCP_TOKEN` | Optional, secret | Unset | Only if the fes.directory endpoint requires a bearer token |
| `OPENROUTER_API_KEY` | Optional, secret (needed so users without their own key can chat) | Key `fes-ai-local-dev` ($10 limit) | New key `fes-ai-prod` with a daily budget and model allowlist (LAUNCH.md step 6) |
| `MCP_ENCRYPTION_KEY` | Required if integrations store credentials, secret | `~/.config/fes-ai/generated.env` | New: `openssl rand -base64 32`, store in vault. Rotating forces every user to reconnect |
| `FES_OWN_KEYS` | Leave unset | Unset | Unset, until the model menu offers the models these keys are for. A comma list of `openai`, `anthropic` lets people save their own key for each ([Model keys](../configuration.md#model-keys)) |
| `FES_HOST_APPS` | Leave unset | Unset | Unset, so nobody can sign in from another app. A JSON list of the apps whose users may ([Host apps](./cloud/host-app-sign-in.md)) |
| `FES_CONNECTED_APPS` | Leave unset | Unset | Unset. A JSON list of what FES AI can't learn from a connected app itself, like the code it refuses with while its AI access is off ([Connected apps](./cloud/connected-app-config.md)) |
| `FES_AI_PLANS` | Leave unset | Unset | Unset (nobody can connect an AI plan). A comma list of `chatgpt`, `grok`, `claude` turns each one on, and taking it off the list turns it off without a deploy |
| `AI_PLAN_ENCRYPTION_KEY` | Only with `FES_AI_PLANS`, secret | Unset | New when the first plan is turned on: `openssl rand -base64 32`, store in vault. To change it, put the new key in front of the old one with a comma ([AI plans](../configuration.md#ai-plans)) |
| `FES_AI_PLANS_TESTERS` | Optional | Unset | While set, a comma list of Clerk user ids: only they can see, connect or use an AI plan |
| `FES_AI_PLANS_STAND_IN` | Never in production | Only in the browser tests | Unset. The address of a made-up provider, which takes the place of the real ones |
| `COMPOSIO_API_KEY` | Optional (the Composio apps on the Integrations page), secret | Key `fes-ai-local-dev` in project `fes_ai` | Scoped key from a separate prod project (for example `fes_ai_prod`) |
| `COMPOSIO_WEBHOOK_SECRET` | Optional, secret | Unset | Signing secret of the prod webhook pointed at `https://<prod-name>.convex.site/composio/webhook` |
| `COMPOSIO_CALLBACK_VERIFIER` | Required in production | Unset | On, read in the dashboards on December 27, 2026, and has to stay on. Composio's verifier URL is `https://ai.fes.directory/connectors/verify`. OAuth sign-ins finish only with both |
| `COMPOSIO_DEFAULT_PERMISSIONS` | Leave unset | Unset | Unset. `all`, or app names as in `gmail,outlook`, takes those apps back to Composio's wider permissions (`docs/fes/connectors-config.md`, section 1) |
| `EXA_API_KEY` | Optional, secret | Unset | Only if web search is wanted |
| `OPEN_METEO_API_KEY` | Optional, secret | Unset: weather and the city against ZIP check use Open-Meteo's free servers | On since December 27, 2026: the key of our commercial plan, which has its own servers. Open-Meteo takes it in the link, so a link must never be logged |
| `SUPERMEMORY_API_KEY` | Optional, secret | Unset | Only if long-term memory is wanted |
| `AUTUMN_SECRET_KEY` | Leave unset | Unset | Unset (billing off) |
| `FES_WORKSPACE_BILLING` | Leave unset | Unset | Set to `on` only when workspace billing is approved and ready. With a key and no workspace support, shared paid routes refuse to spend |
| `FES_GATE_THINKING`, `FES_GATE_SEARCH`, `FES_GATE_IMAGES`, `FES_GATE_LARGE_MODELS`, `FES_GATE_LARGE_UPLOADS`, `FES_GATE_COMPACTION` | Leave unset | Unset | Unset. With billing configured, `on` makes that one capability paid-only: [Billing](../configuration.md#billing) |
| `FES_GATE_CONNECTED_APPS`, `FES_GATE_CUSTOM_SERVERS`, `FES_GATE_SKILLS`, `FES_GATE_ARTIFACTS`, `FES_GATE_MEMORY`, `FES_GATE_LOCKED_CHATS` | Leave unset | Unset | Unset. With billing configured, `on` makes that one capability paid-only: [Billing](../configuration.md#billing) |
| `POSTHOG_PROJECT_TOKEN`, `POSTHOG_HOST` | Optional | Unset | Same token and host as the web app |
| `POSTHOG_LLM_PRIVACY_MODE` | Optional | Unset | `true` to keep prompt and reply text out of PostHog |
| `POSTHOG_PERSONAL_API_KEY`, `POSTHOG_FREE_COST_ENDPOINT` | Optional | Unset | Only used by the free-tier throttle, which needs billing on. Leave unset |
| `BRAINTRUST_API_KEY` | Optional, secret | Unset | Only if tracing is wanted |
| `BRAINTRUST_PROJECT_ID` or `BRAINTRUST_PROJECT_NAME` | Optional | Unset | With the key above (default name `FES AI`) |
| `AXIOM_TOKEN`, `AXIOM_DATASET`, `AXIOM_HOST` | Optional | Unset | Axiom ingest token, dataset (for example `fes-ai-convex`), `https://api.axiom.co` |
| `RESEND_API_KEY`, `RESEND_FROM_EMAIL`, `RESEND_AUDIENCE_ID` | Optional | Unset | Only if sign-up sync, the Platinum invite email or workspace invite emails are wanted |
| `FES_INVITE_EMAIL` | Optional | Unset | `on` emails workspace invites. Needs the Resend key and sender first: [Invite emails](cloud/invite-email-settings.md) |
| `CLERK_WEBHOOK_SECRET` | Required for enrollment, secret | Separate development endpoint | Production Clerk signing secret for `/api/clerk-webhook`; independent of Resend. Never put the Clerk backend API key on Convex. |
| `FES_ACCESS_MODE` | Required operationally | `invite_only` for access tests | `invite_only`; do not use public as a rollback |
| `FES_CHAT_OWNER_NEEDS_SEAT` | Leave unset | Unset | Unset (people who leave a company, or move, keep opening the chats they made there). `on` closes those chats to them; not decided yet ([sharing design](workspaces-sharing-onboarding.md), section 10, item 1) |
| `FES_UPLOAD_REFERENCE_DELETES` | Leave unset | Unset | Unset. `off` only while files people still need are being deleted: [Upload fallback](convex-standard.md#upload-fallback-turn-file-deletes-off) |
| `FES_PLATFORM_ADMIN_USER_IDS` | Required for approval | Dedicated test subjects | Verified operator Clerk subject IDs, comma separated. Not emails. |
| `VERCEL_WEBHOOK_SECRET` | Optional, secret | Unset | Vercel deploy webhook to `https://<prod-name>.convex.site/api/deploy-hook` (tells open tabs a new version shipped) |

Provided by Convex, do not set: `CONVEX_SITE_URL`, `CONVEX_CLOUD_URL`. The
Composio and MCP OAuth callbacks are built from `CONVEX_SITE_URL`.

## Set on both sides

| Variable | Note |
|---|---|
| `AXIOM_TOKEN`, `AXIOM_DATASET` | Set separately on Vercel and Convex. Same token is fine, different datasets are easier to read |
| PostHog token and host | `NEXT_PUBLIC_POSTHOG_*` on Vercel, `POSTHOG_*` on Convex, same values |
| Clerk instance | Publishable and secret keys on Vercel, issuer URL on Convex. All three must come from the **same** Clerk instance |
| Convex deployment | URLs on Vercel, deploy key on Vercel Production. All from the **same** prod deployment |

## Not wired (no variables)

Sentry is not in the codebase. Nothing to set.
