# Model access and money: who pays for the AI in FES AI

Date: 2026-12-22. Evidence labels: **docs** = provider's own page read today; **prior chat** = Aside chat `dn1A97DLy6y8c9JO` (Hatz, Capy, Weave research), re-checked here; **estimate** = my math.

## Bottom line

1. Don't try to make money on tokens. Resellers add 5 to 10 percent on API prices, and a $200 Claude or ChatGPT plan gives roughly 12x to 40x that in API-equivalent use (prior chat, Theo + SemiAnalysis). We can't beat that and shouldn't try.
2. Let people bring their own AI wherever the provider allows it, and make our free default cheap enough that it doesn't matter.
3. Make money on what the model can't do by itself: FES data, actions through connectors, leads, and Roopairs. Credits are a convenience fallback, not the business.

## What providers allow (docs, checked 2026-12-22)

| Path | Allowed in a hosted app like FES AI? | Team pooling? | Notes |
|---|---|---|---|
| **ChatGPT plan via Sign in with ChatGPT** | Yes, after OpenAI approves the app (interest form for paid or hosted apps). Partners already live: Notion, Vercel, Warp, Devin, Lovable | No. Terms ban pooling, sharing, and using one person's plan for another person's request. ChatGPT Business admins can set a workspace share per app | Plans: Go, Plus, Pro, Business. Hard rule: users must be able to use their plan **without paying us or upgrading**. Tokens must stay under the user's control |
| **Claude Pro/Max/Ultra plan** | **No**, unless Anthropic approves. Anthropic says third parties may not offer Claude.ai login or route plan credentials | No | Capy and Aside do this under approval or their own arrangement; we can't assume the same |
| **Claude linked billing** | Yes. A company links its Claude Console org once; per request we choose who pays | Yes, it's company money | Only for orgs with API billing. A subscription-only Claude account can't link |
| **Sign in with Claude** (beta) | Yes, identity only | n/a | Doesn't use their plan |
| **GitHub Copilot via OAuth** | Yes, officially for SaaS apps | Org billing supported | Our users are not developers; low priority |
| **User's own API key** (OpenRouter, later Anthropic/OpenAI) | Yes | Company key is fine | Built in W4 (OpenRouter). OpenRouter BYOK: first $25K/month of provider keys free, then 5 percent |
| **OpenRouter Connect** | Yes, beta, needs OpenRouter to grant access | One org per customer, we get billed and bill them | The clean way to sell metered AI per Service Company later |
| **Vercel Token Pass** | Not a customer path | Shares a pass across *our* Vercel team | $5 to $30/month, open-weight models only. The prior chat listed it as a pooling option for customers; it isn't |
| **Weave Router** | Works technically for coding agents | Pools members' Claude and ChatGPT seats | Pooling conflicts with OpenAI's terms and Anthropic's rules. Fine to study its "own plan first, then fallback" logic; don't ship pooling |

## Corrections to the prior chat

- It said OpenAI prohibits pooling. True, but it missed the bigger news: OpenAI now officially lets people use **their own** ChatGPT plan inside approved commercial apps. That's the sanctioned "bring your own subscription."
- Vercel Token Pass is not a way for customers to share their subscriptions.
- Weave's team pooling is exactly what OpenAI's terms forbid, so it's a reference, not a foundation.
- Claude plan login in third-party apps is not available to us without Anthropic's approval. Linked billing is the allowed Claude path for companies.

## What Whirl already has (repo + whirl.chat)

- Hosted whirl.chat sells subscriptions: Free (15 messages a day), Mini $5, Turbo $12, Mega $30, Platinum $100 and $200. Each plan is a USD usage pool, plus "extra usage" top-ups. That's token resale with margin.
- The code: Autumn plans and a metered USD pool (`usage`, `extra_usage`, `ai_cost`), every turn records its provider cost. Without an Autumn key nothing is metered and everyone gets everything.
- No bring-your-own subscription. Bring-your-own key is what W4 added.
- Decision change: **keep Whirl's billing code (off) instead of deleting it.** The usage pool and top-ups are the "FES credits" machinery we'd want later.

## Cost of a free default (estimate)

A directory turn is short: about 6,000 tokens in and 500 out, with tool results.

| Model | Cost per turn | 1,000 searches |
|---|---|---|
| Claude Sonnet ($3 / $15 per million) | about $0.026 | about $26 |
| Cheap fast model (about $0.30 / $1.20 per million, assumed) | about $0.002 | about $2 |

So we can give everyone free searches on a cheap fast model, with a daily cap enforced in code, and it costs little. Heavy work (big comparisons, long agent runs, premium models) is where people bring their own AI or buy credits.

## Recommended setup for FES AI

| Layer | Who pays | Build when |
|---|---|---|
| Free searches on a cheap fast model, daily cap | Us | Now |
| Use FES inside your own Claude or ChatGPT (fes.directory MCP, ChatGPT app) | The user's plan, $0 to us | Now (endpoint built, needs deploy go) |
| Your own key (OpenRouter now, Anthropic/OpenAI next) | User or company | Built (W4) |
| Sign in with ChatGPT plan usage | User's ChatGPT plan | Apply now; build after approval. Must stay free to use |
| Claude linked billing for companies | Company's Claude org | After first company asks |
| FES credits (Whirl's pool + top-ups), team wallet | Customer pays us, modest margin | Later, for premium models and heavy agents |

Priority order at run time (one function, enforced in code): the user's own connection, then the company connection, then FES credits, then the free tier. Settings: "Never use FES credits", "Ask first", "Use automatically". Never pool one person's plan for someone else.

## Where the money actually comes from

AI is the front door. Revenue comes from things a Claude or ChatGPT plan can't give them:

1. **Data people trust:** verified listings, "Listed by" evidence, coverage, hours. Paid profile upgrades and claiming for Service Companies, labeled honestly.
2. **Leads and actions:** "request service", "ask for a quote", parts and warranty lookups through connectors. Pay per qualified request, or a monthly plan for Service Companies that want them.
3. **Manufacturer and rep tools:** brand pages, which brands get searched where, keeping authorized-servicer lists current. Sold to manufacturers, not end users.
4. **Roopairs:** Service Companies that find work through FES run it in Roopairs. FES AI is a funnel.
5. **Credits:** convenience for people without their own AI, priced fairly. Nice to have, not the plan.

Any paid placement must be labeled (for example "Sponsored") and never change the honest labels.

## Sources

- Claude help center, log in and third-party tools: support.claude.com/en/articles/13189465
- Claude Code legal and compliance: code.claude.com/docs/en/legal-and-compliance
- Linked billing: platform.claude.com/docs/en/manage-claude/oauth-apps/linked-billing
- Sign in with Claude: support.claude.com/en/articles/19079180
- Sign in with ChatGPT terms (2026-11-04): openai.com/policies/sign-in-with-chatgpt-terms
- Sign in with ChatGPT for open-source and hosted apps: developers.openai.com/siwc/token-sharing-open-source
- OpenRouter BYOK and pricing: openrouter.ai/docs/guides/overview/auth/byok, openrouter.ai/pricing
- OpenRouter Connect: openrouter.ai/docs/guides/overview/auth/openrouter-connect
- Vercel Token Pass billing: vercel.com/docs/ai-gateway/token-pass/billing
- Weave subscription accounts: docs.weaveos.com/router/subscription-accounts
- GitHub Copilot SDK OAuth: docs.github.com/en/copilot/how-tos/copilot-sdk/setup/github-oauth
- Whirl pricing: whirl.chat/pricing, whirl.chat/platinum; Whirl configuration docs
