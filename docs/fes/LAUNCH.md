# FES AI launch runbook

Takes FES AI from the Mac setup (local Convex, `next start` on 3006, Cloudflare
tunnel to fes-ai.roopairs.dev, Clerk dev instance, shared demo user) to
`https://ai.fes.directory` on Vercel, Convex Cloud and a Clerk production
instance. Every variable is in [env-manifest.md](env-manifest.md).

Steps marked **OWNER** need the owner to click, approve, pay or change DNS.
Everything else is commands or settings an agent can do once the owner says go.
Placeholders look like `<prod-name>`. Real values go in the vault, never here.

## 0. Before go

| Check | How |
|---|---|
| Production branch picked | **OWNER**: FES work lives on `fes/integration` (about 50 commits ahead of `main`). Merge it into `main` and use `main` as Vercel's production branch (recommended), or point Vercel at `fes/integration` |
| FES data endpoint live | `https://fes.directory/mcp/fes` must answer (fes-app branch `fes-mcp-tools`, owned by the FES Directory chat). Test: `curl -s -X POST https://fes.directory/mcp/fes -H 'Content-Type: application/json' -H 'Accept: application/json, text/event-stream' -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'` lists the FES tools |
| Tests green at the launch commit | CI on the branch (backend tsc, bun tests, vitest, web typegen and tsc) |
| Secret scan clean | `bun run secrets:scan` |

## 1. Convex Cloud production deployment

1. Convex dashboard: the FES AI project (create it with `bunx convex dev`
   once if it only exists as the local anonymous backend; that is a free
   Convex account, **OWNER** if a new account is needed).
2. Open the project's **Production** deployment. Note `<prod-name>`:
   - `https://<prod-name>.convex.cloud` (client URL)
   - `https://<prod-name>.convex.site` (HTTP actions: webhooks, OAuth callbacks)
3. Settings, Deploy keys: create a **production deploy key**. It goes into
   Vercel Production as `CONVEX_DEPLOY_KEY` (step 3). Do not add it to GitHub
   secrets: `.github/workflows/deploy-convex.yml` skips itself in this repo,
   and only the Vercel build deploys Convex, in lockstep with the web app.
4. Set the backend env (from `packages/backend`; generate fresh keys, never
   reuse dev ones, and save them in the vault first):

   ```sh
   bunx convex env set --prod CLERK_JWT_ISSUER_DOMAIN https://clerk.ai.fes.directory
   bunx convex env set --prod SITE_URL https://ai.fes.directory
   bunx convex env set --prod MODEL_KEY_ENCRYPTION_KEY "$(openssl rand -base64 32)"
   bunx convex env set --prod MCP_ENCRYPTION_KEY "$(openssl rand -base64 32)"
   bunx convex env set --prod FES_DIRECTORY_MCP_URL https://fes.directory/mcp/fes
   bunx convex env set --prod OPENROUTER_API_KEY <key from step 6>
   bunx convex env set --prod COMPOSIO_API_KEY <key from step 5>
   ```

   `--prod` needs a logged-in CLI (`bunx convex login`) or
   `CONVEX_DEPLOY_KEY=<prod key>` in the shell. The dashboard's Environment
   Variables page works too. Leave `AUTUMN_SECRET_KEY` unset (billing off).
5. The first deploy happens in the Vercel build (step 3). To push functions
   before the web app exists: `CONVEX_DEPLOY_KEY=<prod key> bunx convex deploy -y`.

## 2. Clerk production instance

1. **OWNER**: Clerk dashboard, app "FES AI", **Create production instance**.
   Domain: `ai.fes.directory` (the subdomain, so Clerk's records sit under it
   and never touch fes.directory, which runs Better Auth).
2. **OWNER (DNS)**: add the CNAME records Clerk lists on the Vercel DNS zone
   for fes.directory (Roopairs team, Domains, fes.directory). Typically
   `clerk.ai`, `accounts.ai`, `clkmail.ai`, `clk._domainkey.ai`,
   `clk2._domainkey.ai`. Use exactly what Clerk shows. Wait for Clerk to show
   them verified and the certificates issued.
3. Google sign-in: production instances need your own Google OAuth
   credentials. **OWNER**: Google Cloud Console (the existing Roopairs project
   is fine), APIs and Services, Credentials, Create OAuth client ID, Web.
   Authorized JavaScript origin `https://ai.fes.directory`; redirect URI is
   the one Clerk shows (Configure, SSO connections, Google, Use custom
   credentials), normally `https://clerk.ai.fes.directory/v1/oauth_callback`.
   Paste client ID and secret into Clerk. Scopes: email and profile only, so
   the consent screen needs branding and to be **In production**, not a
   Google verification review.
4. Enable email sign-in too (matches dev). Turn off anything not used.
5. Convex integration: Configure, Integrations, **Convex**, enable. This
   creates the JWT template named `convex`. Confirm it exists with that exact
   name. Add the admin claim to it:
   `{ "role": "{{user.public_metadata.role}}" }`.
6. API keys: copy `pk_live_...` and `sk_live_...` into Vercel Production
   (step 3). The Frontend API URL must equal `CLERK_JWT_ISSUER_DOMAIN`.
7. Allowed origins: the app and Clerk share `ai.fes.directory`, so nothing is
   needed for the web app. If the console is hosted on another origin, add it:

   ```sh
   curl -X PATCH https://api.clerk.com/v1/instance \
     -H "Authorization: Bearer $CLERK_SECRET_KEY" \
     -H "Content-Type: application/json" \
     -d '{"allowed_origins":["https://ai.fes.directory"]}'
   ```

8. Admin: set the owner's user public metadata to `{ "role": "admin" }`.
9. Do **not** create the shared demo user in production.

## 3. Vercel project (Roopairs team)

1. **OWNER** (or an agent with the owner's go): Vercel, Roopairs team, Add
   New Project, import `roopairs-labs/fes-ai`. Name `fes-ai`.
2. Settings that `apps/v2/vercel.json` does not cover:
   - Root Directory: `apps/v2`
   - Include files outside the root directory in the Build Step: **on**
     (needed for `packages/backend` and the root `bun.lock`)
   - Production branch: from step 0
   - Node.js version: 22.x or newer
3. Already in `apps/v2/vercel.json` (checked into the repo):
   - Framework `nextjs`
   - Install `cd ../.. && bun install --frozen-lockfile` (Bun workspaces from
     the repo root; Vercel detects `bun.lock` and provides Bun 1)
   - Build `bash scripts/vercel-build.sh`: with `CONVEX_DEPLOY_KEY` it runs
     `convex deploy` from `packages/backend` and builds the web app against
     that deployment; a Production build without the key fails on purpose.
     `bun run build` also bundles `public/artifact-runtime.js` with
     `Bun.build`, which is why the build runs under Bun.
4. Environment variables, **Production** (values from steps 1, 2):
   `CONVEX_DEPLOY_KEY`, `NEXT_PUBLIC_CONVEX_URL`, `NEXT_PUBLIC_CONVEX_SITE_URL`,
   `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY`, `CLERK_SECRET_KEY`,
   `NEXT_PUBLIC_SITE_URL=https://ai.fes.directory`. Mark secrets Sensitive.
   **Never** `FES_DEMO_USER_ID`: the build refuses it
   (`apps/v2/lib/demo-mode.ts`).
5. **Preview**: Clerk **dev** keys and a Convex dev deployment's URLs, no
   `CONVEX_DEPLOY_KEY` (previews then build against the dev backend and never
   touch prod). Or turn preview deployments off until needed.
6. Deploy once. The build log shows `convex deploy` pushing functions, then
   `next build`.
7. Push-to-deploy without the Vercel GitHub app: `.github/workflows/deploy.yml`
   runs after CI passes on a push to `main` and calls `vercel deploy --prod`,
   so the build (and `convex deploy`) runs on Vercel with the Sensitive env
   vars. `--prebuilt` would not work: `vercel pull` returns placeholders for
   Sensitive vars. GitHub secrets: `VERCEL_TOKEN` (Vercel token
   `fes-ai-github-actions`, team Roopairs, scoped to project `fes-ai`,
   expires 2027-12-23), `VERCEL_ORG_ID`, `VERCEL_PROJECT_ID`.

## 4. Custom domain ai.fes.directory

fes.directory's DNS is on Vercel nameservers in the same Roopairs team.

1. **OWNER (DNS)**: project `fes-ai`, Settings, Domains, Add
   `ai.fes.directory`, assign to Production. Vercel adds the record in the
   fes.directory zone itself because the zone is in the same team. Do not
   touch `fes.directory`, `www`, or the redirect domains on the
   `fes-directory` project.
2. Wait for the certificate. `curl -sI https://ai.fes.directory` returns 200
   or a redirect to sign-in.
3. With the domain on the project, `VERCEL_PROJECT_PRODUCTION_URL` becomes it,
   but keep `NEXT_PUBLIC_SITE_URL` set explicitly.

## 5. Composio (Settings > Connectors)

1. **OWNER**: in org `roopairs`, create a separate project for production
   (for example `fes_ai_prod`) so prod connected accounts, the webhook and
   the verifier don't mix with local dev. Hobby plan, $0.
2. Create an API key with full access (the default read-only key can't run
   sessions or tools). Store it in the vault, set `COMPOSIO_API_KEY` on Convex
   prod.
3. Webhook: Project Settings, Webhooks, URL
   `https://<prod-name>.convex.site/composio/webhook`, connected-account
   events (expired or revoked). Copy the signing secret to
   `COMPOSIO_WEBHOOK_SECRET` on Convex prod.
4. OAuth user verification: Project Settings, set the callback verifier URL
   to `https://ai.fes.directory/connectors/verify`. **Then** set
   `COMPOSIO_CALLBACK_VERIFIER=on` on Convex prod. In that order: with the
   flag on and no verifier URL, connections never finish.
5. Test: connect one app in Settings > Connectors, see it land as connected
   for the signed-in user only.

## 6. OpenRouter production key and the free-use cap

Users with their own OpenRouter key (Settings > Models) use it. Everyone else
runs on `OPENROUTER_API_KEY` (`convex/modelKeys/resolve.ts`). With billing off
there is no per-user cap in code today, so the key itself is the cap.

1. **OWNER**: OpenRouter, org Roopairs, create key `fes-ai-prod`. Credit
   limit with **daily** reset (resets 00:00 UTC), for example $5/day.
   Requests past it are rejected until the reset. Keep auto top-up off and
   buy a small credit balance (**OWNER**, spends money).
2. Model access policy on that key (Guardrails): allowlist only the cheap
   models the app calls on the shared key:
   - `openai/gpt-5.4-nano` (the Fast chat tier)
   - `google/gemini-2.5-flash-lite` (titles, store categorization)
   - `google/gemini-3.5-flash-lite` (home suggestions)
   - `google/gemini-3.5-flash` (compaction)
   - `openai/whisper-large-v3-turbo` (voice input)
3. Known gap: the chat default is `Auto` (`openrouter/auto`), and Basic, Max
   and Image are pickable. With the allowlist, a no-key user on those gets an
   error instead of a reply. Before launch, pick one:
   - **A (recommended, small code change, not in this branch)**: when the key
     source is `deployment`, run the turn on `Fast` and count turns per user
     per day with a fixed cap (for example 30). Keep the key budget as the
     hard backstop.
   - **B**: ship with the allowlist and tell no-key users to pick Fast or add
     their own key.
   - **C**: turn on Autumn billing (free plan `messages` meter). Needs an
     Autumn and Stripe account, so **OWNER**.
4. Set `OPENROUTER_API_KEY` on Convex prod. Never reuse `fes-ai-local-dev`.

## 7. Observability (only what is wired)

| Tool | Wired? | To turn on |
|---|---|---|
| Sentry | No | Nothing to do |
| Axiom | Yes: `proxy.ts` request logs, `instrumentation.ts` errors, `/api/axiom` vitals, Convex telemetry | `AXIOM_TOKEN` and `AXIOM_DATASET` on Vercel and on Convex (plus `AXIOM_HOST`). Optional; skip at launch if no Axiom account |
| PostHog | Yes: `instrumentation-client.ts`, Convex LLM events | `NEXT_PUBLIC_POSTHOG_*` on Vercel, `POSTHOG_*` on Convex, `POSTHOG_LLM_PRIVACY_MODE=true` recommended. Optional |
| Braintrust | Yes, Convex only | `BRAINTRUST_API_KEY`. Optional |

Convex dashboard logs and Vercel runtime logs cover launch day without any of
these.

## 8. Go-live checklist

Run in order. Each line needs its evidence before the next.

- [ ] Step 0 done: production branch picked, `/mcp/fes` answers, CI green
- [ ] Convex prod env shows every Required var in env-manifest.md
- [ ] Clerk production instance verified (DNS green), Google sign-in on, `convex` template present
- [ ] Vercel Production env set; `FES_DEMO_USER_ID` absent from Production
- [ ] Production deployment built; log shows `convex deploy` then `next build`
- [ ] `https://ai.fes.directory` serves with a valid certificate
- [ ] Sign in with Google as a real user; signed-out visit shows the sign-in prompt, **not** a redirect to `/try`
- [ ] `https://ai.fes.directory/try` redirects to `/` and does not sign anyone in
- [ ] Chat: "Hobart slicer repair near 94538" returns FES cards with real data
- [ ] A user without their own key gets a reply (or the expected message for option B), and the OpenRouter activity page shows it on `fes-ai-prod`
- [ ] Settings > Models: saving a personal OpenRouter key works
- [ ] Settings > Connectors: one Composio connection completes through `/connectors/verify`
- [ ] Convex logs: no `CLERK_JWT_ISSUER_DOMAIN` or encryption-key errors
- [ ] Tell testers the new address; then stop the Mac tunnel (`fes-ai-preview-3`) and point fes-ai.roopairs.dev at nothing or keep it as a dev link with Clerk dev keys

## 9. Rollback

| What broke | Do |
|---|---|
| Web app regression | Vercel, Deployments, previous Production deployment, **Instant Rollback**. Seconds, no rebuild |
| Backend function bug | Revert the commit and redeploy (Vercel rebuild pushes the old functions). Convex has no one-click function rollback. Schema changes must stay backward compatible so the old code still reads new rows |
| Bad env value | Fix it in Convex (takes effect at once) or Vercel (redeploy) |
| Runaway model spend | OpenRouter: disable `fes-ai-prod` (or set its limit to 0). Chats for no-key users stop; own-key users keep working |
| Auth broken | Check Clerk DNS and that `CLERK_JWT_ISSUER_DOMAIN` equals the production Frontend API URL. Last resort: remove `ai.fes.directory` from the project and send testers back to the Mac link |
| Full stop | Remove the `ai.fes.directory` domain from the Vercel project. The app goes dark; data stays in Convex |

The Mac setup keeps working the whole time as the fallback: its own Convex,
Clerk dev instance and tunnel are untouched by any step here.

## 10. Monthly cost at low traffic

Fixed costs for a few hundred users and a few thousand chats a month, as of
December 2026. Model spend is separate and capped by step 6.

| Service | Plan | Cost |
|---|---|---|
| Vercel | Roopairs team is already on Pro ($20/month platform fee that includes $20 of usage credit) | About $0 extra; a small project fits in the included credit |
| Convex | Free/Starter: 1M function calls, 0.5 GB storage, 1 GB egress included. Pro is $25 per developer per month, only needed for custom domains, log streaming or backups | $0 |
| Clerk | Hobby: free up to 50,000 monthly retained users per app, production instances included. Pro is $25/month | $0 |
| Composio | Hobby: $0, 100,000 tool calls per month (20,000 on Composio-managed apps), no card | $0 |
| Domain | fes.directory already owned | $0 |
| OpenRouter | Pay as you go on credits, plus a fee on credit purchases (the first $10 purchase cost $10.80) | Capped by the daily budget: at $5/day at most about $150/month; at realistic low traffic on gpt-5.4-nano, a few dollars |

Expected total: about **$0 fixed plus model spend**, with a hard worst case of
the OpenRouter daily cap times 31.

Sources: vercel.com/docs/plans/pro-plan, convex.dev/pricing,
clerk.com/pricing, composio.dev/pricing.md,
openrouter.ai/docs/guides/features/guardrails.
