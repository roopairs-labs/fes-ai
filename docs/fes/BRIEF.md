# FES AI brief

## Goal
FES AI is a chat-first way to find anything in the commercial food equipment (FES) industry: service companies, manufacturers, reps, dealers, parts and brands. The first screen is a chat. The chat searches, shows listings as cards, compares, checks coverage by ZIP and opens profiles. It is a real product, not a demo.

## Starting point
- This repo is a clone of Whirl (github.com/whirlchat/whirl, MIT, Next.js 16 + Convex + Clerk + OpenRouter via AI SDK). Keep the MIT notice. `apps/v2` is the app. `packages/backend` is Convex.
- Data comes from FES Directory (fes.directory, private repo `roopairs-labs/fes-directory`, local `~/Projects/industry-directory/fes-app`, Supabase Postgres). FES Directory stays as is. FES AI reads its data through a read-only, typed tool surface (MCP). No Dirstarter code may be copied into this public repo.
- Design: Cursor x Roopairs tokens. Source of truth `~/Projects/industry-directory/fes-prototype/` (styles.css tokens, app.js behavior, data.js shape) and `/Users/david/.aside/u/0/sessions/2026-12-13_nz7aa7MTEWWKpOi9/artifacts/fes-design-tokens.md`.

## Product pillars
1. Chat-first discovery with listing cards, profile panels, map and ZIP coverage rendered inline.
2. Connectors in Settings run on Composio (per-user auth configs and connected accounts).
3. Custom industry connectors (OEM service locators, parts sites, portals), built by studying each site's network requests. Public pages directly. Sign-in portals only under the user's own login. Skip sites whose terms forbid it.
4. Bring your own model: users connect their own model key.

## Rules
- Honest data labels from FES Directory: "Listed by <manufacturer>" not "authorized" without a document; "Coverage not confirmed"; never guess hours.
- No bulk or in-app email to scraped addresses. Contact is tel:/mailto: only.
- Secrets never reach the model, the repo or chat. Public repo: run a secret scan before every push.
- Never write FES production data from FES AI.
- UI words: "Service Companies", never "shop" or "Tools". "Pricebook" is one word.
- Writing: no em dashes, plain language.
