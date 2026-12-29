# Configuration

Whirl reads its configuration from environment variables in two places:

- **The Convex deployment**, for everything the backend does. Set these with
  `bunx convex env set NAME value` from `packages/backend` (add `--prod` for
  production), or in the Convex dashboard. They never go in a file.
- **The web app** (`apps/v2/.env.local` locally, your host's settings in
  production).

A few secrets have to match on both sides; they're marked _shared_ below.

## The minimum

| Where    | Variable                            | What it's for                                         |
| -------- | ----------------------------------- | ----------------------------------------------------- |
| Convex   | `CLERK_JWT_ISSUER_DOMAIN`           | Your Clerk Frontend API URL, so Convex trusts sign-ins |
| Convex   | `MODEL_KEY_ENCRYPTION_KEY`          | Encrypts the model keys each user adds in Settings > Models. 32 bytes, base64 |
| Convex   | `SITE_URL`                          | The web app's public origin, for share links, OAuth returns, and emails. Defaults to `http://localhost:3000` |
| Web app  | `NEXT_PUBLIC_CONVEX_URL`            | Your deployment's `.convex.cloud` URL                 |
| Web app  | `NEXT_PUBLIC_CONVEX_SITE_URL`       | Your deployment's `.convex.site` URL                  |
| Web app  | `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY` | Clerk publishable key                                 |
| Web app  | `CLERK_SECRET_KEY`                  | Clerk secret key                                      |
| Web app  | `NEXT_PUBLIC_SITE_URL`              | Public origin for canonical URLs and share cards. Filled in automatically on Vercel |

With just these, each user adds their own OpenRouter key in Settings >
Models and gets the full chat experience: every model, thinking, artifacts,
sharing, folders, locked and incognito chats, and image generation. Until a
user adds a key, their replies show a prompt to add one.

## Optional features

Each of these switches on with its keys. Until then, Whirl hides the
controls it can't honor instead of letting them fail.

| Feature              | Where  | Variables                                  | Without it                                                          |
| -------------------- | ------ | ------------------------------------------ | ------------------------------------------------------------------- |
| Shared model key     | Convex | `OPENROUTER_API_KEY`                       | Users without their own key are asked to add one; store categorization skips |
| Integrations (MCP)   | Convex | `MCP_ENCRYPTION_KEY`                       | Connecting an integration that stores credentials fails with a clear error |
| Web search           | Convex | `EXA_API_KEY`                              | The search toggle hides, and replies run without the web            |
| Long-term memory     | Convex | `SUPERMEMORY_API_KEY`                      | Memory stays off                                                    |
| Billing              | Convex | `AUTUMN_SECRET_KEY`                        | Everyone gets every feature, nothing is metered, and plan UI hides |
| AI plans             | Convex | `FES_AI_PLANS`, `AI_PLAN_ENCRYPTION_KEY`   | Nobody can connect a plan of their own, and nothing about it shows  |
| Own OpenAI and Anthropic keys | Convex | `FES_OWN_KEYS`                    | Only an OpenRouter key can be saved, under Advanced in Settings > Models |
| FES Data             | Convex | `FES_DATA_ENABLED`, `FES_DATA_URL`, `FES_DATA_KEY` | Chat has no machine, part, manual or offer tools, and nothing about it shows |
| Composio integrations| Convex | `COMPOSIO_API_KEY`                         | Composio listings can't be installed                                |

### Integrations

`MCP_ENCRYPTION_KEY` encrypts the headers and OAuth tokens Whirl stores for
each integration. It must decode to exactly 32 bytes:

```sh
bunx convex env set MCP_ENCRYPTION_KEY "$(openssl rand -base64 32)"
```

Don't rotate it casually: credentials encrypted with the old key can't be
read with a new one, so everyone would have to reconnect.

### Model keys

Each user's keys are stored encrypted with
`MODEL_KEY_ENCRYPTION_KEY` and only decrypted server-side, right before a
model call. It's its own key, separate from `MCP_ENCRYPTION_KEY`, so
rotating one never signs anyone out of the other. It must decode to exactly
32 bytes:

```sh
bunx convex env set MODEL_KEY_ENCRYPTION_KEY "$(openssl rand -base64 32)"
```

Rotating it makes every saved key unreadable, and users have to paste theirs
again.

A request runs on the user's own key when OpenRouter accepted it, else on
`OPENROUTER_API_KEY` when that's set, else the reply asks the user to add a
key. Chat, locked chats, voice input, image painting, titles and compaction
follow that rule. Store categorization (a global sweep) only ever uses
`OPENROUTER_API_KEY`.

Everyone can save an OpenRouter key. `FES_OWN_KEYS`, a comma list of `openai`
and `anthropic`, lets them save a key from those providers too, and moves the
keys in Settings > Models into a "Your API keys" group. Empty means neither.
Taking a provider off the list hides its row and refuses saving and checking
its keys. Saved keys stay, and removing one is always allowed.

A chat reply runs on such a key when the person picked one of that provider's
models from the catalog. The provider bills them, and it takes no free message
and no balance here. If their key or account can't answer, the reply says so
and never moves to another key by itself. The built-in choices (Auto, Fast and
the rest), locked chats, voice input, image painting, titles and compaction
stay with OpenRouter.

Once an AI plan or one of those keys can be used here, people can pause a plan
or a key without removing it, and a workspace's owners and admins can turn
members' own plans and keys off in Settings > Workspace. A message that was
sent on a plan or key that is off by the time it's answered says so. Without
either switch, none of this shows or has any effect.

A key is checked by listing the provider's models, which costs nothing and
can't tell whether the account has money left. A key the provider turns down
isn't saved, and neither is a key that may not list models: an OpenAI key
without that permission, or an Anthropic key that isn't tied to one workspace.

### AI plans

People can connect an AI plan of their own (`convex/aiPlans/`). It's off
until `FES_AI_PLANS` names the providers, separated by commas: `chatgpt`,
`grok`, `claude`. Taking one off the list stops new sign-ins, and running
replies stop at their next model request. Nobody's connection is deleted.
`FES_AI_PLANS_TESTERS`, a comma list of user ids, narrows it down: while it's
set, only those people can see, connect or use a plan.

Tokens are stored encrypted with `AI_PLAN_ENCRYPTION_KEY`, a key of its own
that must decode to exactly 32 bytes:

```sh
bunx convex env set AI_PLAN_ENCRYPTION_KEY "$(openssl rand -base64 32)"
```

To change it, put the new key in front of the old one, separated by a comma.
New tokens use the first key, and the others still open what they encrypted.
Once the old key is taken out, anyone whose plan hasn't been used since has to
sign in to it again.

ChatGPT and Grok are built in so far, so naming `claude` does nothing yet.
`FES_AI_PLANS_STAND_IN` holds the address of a made-up provider that takes the
place of all three, for tests and for working locally. Only an address on the
same machine counts. With any other address every provider is off.

### Free tier

A user on `OPENROUTER_API_KEY` (no key of their own) is on the free tier.
Every chat turn runs on one fast model whatever the picker says, thinking
and image painting stay off, locked chats ask for their own key, and there is
a fixed number of messages per UTC day. A workspace's members share theirs:
each active member adds `FES_FREE_DAILY_LIMIT`, and anyone can use any of
them. Someone without a workspace has their own. A message comes out of the
sender's own first, and then out of the teammate's with the most left. The
count follows people when they join or leave, so what a team used stays used.
A global daily ceiling across all free users sits under the OpenRouter key's
own budget. Users with their own key skip all of this. On a billed
deployment, paid plans skip it too. The picker shows the free model, what's
left, and when the count resets on the reader's own clock. Past the cap the
reply says the same, or to add a key in Settings > Models. Once the count has
reset, it offers a retry.

A reply that fails gives its message back: the provider refused it, it broke
off or went silent partway, it came back empty, or the server died. Each user
gets back at most `FES_FREE_DAILY_LIMIT` messages a day. A reply the user
stops still counts, unless the model hadn't been asked yet.

Voice input, chat summaries and chat titles also run on `OPENROUTER_API_KEY`.
Each user gets 100 recordings, 10 summaries and 100 titles per UTC day
([`convex/freeTier/jobs.ts`](../packages/backend/convex/freeTier/jobs.ts)).
Past that, voice input says so, a long chat goes on without a new summary
until the next day, and a new chat is named after its first message. Setting
`FES_FREE_DAILY_LIMIT` to `0` stops all three. As with messages, a user's own
key and paid plans have no limit.

| Variable                      | Default | Meaning                                                    |
| ----------------------------- | ------- | ---------------------------------------------------------- |
| `FES_FREE_MODEL`              | `Fast`  | Chat tier for free turns: `Fast`, `Basic` or `Max`, or that tier's slug. `Fast` is `openai/gpt-5.4-nano`. Anything else falls back to `Fast` |
| `FES_FREE_DAILY_LIMIT`        | `30`    | Messages each user adds per UTC day: 3 members share 90. `0` closes the free tier |
| `FES_FREE_GLOBAL_DAILY_LIMIT` | `2000`  | Messages per UTC day across all free users                 |

Counts live in the `freeUsageDaily` table, and `freeMessageClaims` records
which reply took each message. Older days are pruned daily.

### Billing

Billing runs on [Autumn](https://useautumn.com), with Stripe behind it. If
you configure `AUTUMN_SECRET_KEY`, enable `FES_WORKSPACE_BILLING=on` only
after the billing account and its products are ready. Without workspace
billing, shared paid routes refuse to spend. With it, the sender's active
workspace pays, owners and admins manage its subscription and buy credits,
and other members see the remaining allowance. Billing never moves an
existing charge to another customer when someone changes workspaces.

Your Autumn account needs these products and features, because the gates in
[`convex/inference/billing.ts`](../packages/backend/convex/inference/billing.ts)
look them up by id.

**Products**

| Id              | Role                                                    |
| --------------- | ------------------------------------------------------- |
| `mini`, `turbo`, `mega` | The paid plans, smallest to largest             |
| `platinum`, `platinum_max` | The invite-only premium line (`convex/platinum.ts`) |
| `extra_usage`   | A top-up add-on                                         |

**Features**

| Id                               | Type                | Role                                           |
| -------------------------------- | ------------------- | ---------------------------------------------- |
| `messages`                       | Metered, count      | The free plan's message allowance              |
| `usage`                          | Metered, USD        | The paid plans' shared usage pool              |
| `extra_usage`                    | Metered, USD        | The top-up balance, drawn after `usage`        |
| `ai_cost`, `search`              | Metered, USD        | What turns and searches deduct from the pool   |
| `basic`, `pro`, `max`            | Boolean             | Plan entitlements (any one means "paid")       |
| `reasoning`, `can_search`        | Boolean             | Thinking and web search entitlements           |

Public pricing shows the flat monthly amounts reported by Autumn, not
hardcoded plan prices. Credits are purchased through hosted checkout.
Keep automatic top-up disabled: a reply reservation can trigger it before
the work is settled.

#### Optional paid-only capabilities

Each Convex variable is off by default. Set it to `on` only to restrict that
one capability with billing configured. An unrecognized value leaves the
capability open and logs the variable name.

| Variable | What changes for a free plan when on |
| --- | --- |
| `FES_GATE_THINKING` | FES AI's thinking controls require reasoning entitlement. The shared free tier already runs without thinking. This does not control how a connected plan's or direct key's provider reasons internally. |
| `FES_GATE_SEARCH` | The web search tool requires a paid plan. Opening a specific URL remains separate. |
| `FES_GATE_IMAGES` | Generating images through the Image tier or chat tool requires image entitlement. Existing image passes remain valid. |
| `FES_GATE_LARGE_MODELS` | The console's restricted model tiers and text models from the catalog require a paid plan. |
| `FES_GATE_LARGE_UPLOADS` | Non-image files over 1 MB cannot be sent; an old oversized attachment is replaced by a note in model context, not deleted. |
| `FES_GATE_COMPACTION` | Both manual and automatic chat summaries require a paid plan. |
| `FES_GATE_CONNECTED_APPS` | Connecting or reconnecting catalog and store apps, and using their tools in chat, requires a paid plan. Existing connections are not deleted. |
| `FES_GATE_CUSTOM_SERVERS` | Testing, signing in to, or using a custom MCP server in chat requires a paid plan. Existing servers are not deleted. |
| `FES_GATE_SKILLS` | Installing store skills and using store or custom skills in chat requires a paid plan. Built-in playbooks still work. |
| `FES_GATE_ARTIFACTS` | Asking chat to create or edit HTML and React artifacts requires a paid plan. People can still open existing artifacts. Charts and documents are separate. |
| `FES_GATE_MEMORY` | Memory settings, sync, and use in chat require a paid plan. The switch doesn't delete memory or change incognito behavior. |
| `FES_GATE_LOCKED_CHATS` | New replies in locked chats require a paid plan. People can always open an existing locked chat they have access to, using its password or recovery key. Model and retention checks still apply. |

An open capability is not unlimited. The shared free tier still selects its
configured model and enforces its daily caps. The app keeps provider and
upload limits, workspace access checks, and locked/incognito chat rules.
Free deployment-funded summaries still have a daily cap.

## Observability

All optional, all off by default.

| Service      | Where   | Variables                                                         |
| ------------ | ------- | ----------------------------------------------------------------- |
| PostHog      | Web app | `NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN`, `NEXT_PUBLIC_POSTHOG_HOST`  |
| PostHog      | Convex  | `POSTHOG_PROJECT_TOKEN`, `POSTHOG_HOST`, `POSTHOG_LLM_PRIVACY_MODE` |
| Axiom        | Web app | `AXIOM_TOKEN`, `AXIOM_DATASET`                                    |
| Axiom        | Convex  | `AXIOM_TOKEN`, `AXIOM_DATASET`, `AXIOM_HOST`                      |
| Braintrust   | Convex  | `BRAINTRUST_API_KEY`, plus `BRAINTRUST_PROJECT_ID` or `BRAINTRUST_PROJECT_NAME` (default `Whirl`) |

Set `POSTHOG_LLM_PRIVACY_MODE=true` to keep prompt and reply text out of
PostHog's LLM analytics events. Convex sends these services nothing about a
locked chat, and never traces an incognito one.

### The free-tier overload throttle

When billing is on, Whirl can tighten free users' daily message cap while
free traffic is expensive. It reads today's free-tier spend from a saved
PostHog endpoint:

| Variable                     | Value                                                          |
| ---------------------------- | -------------------------------------------------------------- |
| `POSTHOG_PERSONAL_API_KEY`   | A personal API key with read access                            |
| `POSTHOG_FREE_COST_ENDPOINT` | The endpoint's `/run` URL, returning today's free spend in USD |

Leave either unset and the throttle never engages.

## Email

| Variable               | Where  | What it's for                                                        |
| ---------------------- | ------ | -------------------------------------------------------------------- |
| `RESEND_API_KEY`       | Convex | Sending through [Resend](https://resend.com)                         |
| `RESEND_FROM_EMAIL`    | Convex | The sender, on a domain verified in Resend, like `Whirl <hello@your-domain>` |
| `RESEND_AUDIENCE_ID`   | Convex | The audience new sign-ups are added to                               |
| `CLERK_WEBHOOK_SECRET` | Convex | Verifies Clerk's webhook at `https://<name>.convex.site/api/clerk-webhook` |

## Deployment

| Variable                 | Where   | What it's for                                                                  |
| ------------------------ | ------- | ------------------------------------------------------------------------------ |
| `VERCEL_WEBHOOK_SECRET`  | Convex  | Verifies Vercel's deploy webhook at `/api/deploy-hook`, which prompts open tabs to refresh after a release |
| `GIT_COMMIT_SHA`         | Web app | The build's version, for that same prompt. Vercel provides its own              |
| `DEV_ALLOWED_ORIGINS`    | Web app, console | Extra hosts allowed to reach the dev server, comma-separated            |

Older deployments may still set the site origin as `WHIRL_SITE_URL`,
`APP_ORIGIN`, or `CLIENT_ORIGIN`. Those keep working, but `SITE_URL` wins
when it's set.

## Other apps

**Console** (`apps/console/.env.local`)

| Variable                     | What it's for                              |
| ---------------------------- | ------------------------------------------ |
| `VITE_CONVEX_URL`            | Same deployment as the web app             |
| `VITE_CLERK_PUBLISHABLE_KEY` | Same Clerk instance as the web app         |
| `VITE_APP_URL`               | The web app's address, for "Open Whirl"    |
| `VITE_POSTHOG_PROJECT_TOKEN`, `VITE_POSTHOG_HOST` | Optional analytics    |
