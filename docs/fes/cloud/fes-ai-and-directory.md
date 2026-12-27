# FES AI and FES Directory: merge, or one calls the other

Backlog item 40. Written Dec 26, 2026 (Pacific) from this repo at `e0aac3d` and vendor docs read the same day.

**Short answer:** don't merge. FES AI keeps calling FES Directory, and the two start to link to each other so they feel like one product. The full reason is at the end.

**How to read this.** Facts about our own code and docs name the file. Outside facts link to the page. Every outside page was read on Dec 26, 2026, and they are listed in [Outside sources](#outside-sources). Lines marked **Assumption** have not been checked.

## What is settled and what is open

On Dec 22 we decided that fes.directory owns the listing data and its label rules, and that chat calls it at `/mcp/fes` ([ARCHITECTURE.md](../ARCHITECTURE.md), decisions 1 and 2). That beat copying the data into Convex and running a second service on the directory's database.

Three things make the question worth asking again:

- **FES AI now has its own business records:** workspaces, service requests and orders.
- **A lot of new industry data is planned:** models, parts, manuals and coverage ([backlog](../../../ops/BACKLOG.md) items 60 to 66). It needs one home.
- **Coverage is empty.** On Dec 22 the directory had no published service areas in production, so every coverage answer was "unknown" ([transcripts README](../mcp-transcripts/README.md)). People who could confirm coverage will be using FES AI, and nothing carries that back to the directory.

## How the two fit together today

| | FES AI | FES Directory |
|---|---|---|
| Address | ai.fes.directory | fes.directory |
| What it is | Chat, workspaces, service requests, orders | Public listing pages and the data behind them |
| Who can use it | Invited beta members | Anyone |
| Sign-in system | Clerk | Better Auth |
| Data store | Convex | Supabase Postgres |
| Code | This repo, public, MIT | Private repo, built on the Dirstarter template |
| Size | 68 Convex tables and about 57,000 lines of backend code, tests excluded (counted Dec 26) | 193 published companies, 214 public locations, 290 brands (Dec 22) |

From [BRIEF.md](../BRIEF.md), [LAUNCH.md](../LAUNCH.md), [beta-release.md](../beta-release.md) and [fes-data-tools.md](../research/fes-data-tools.md).

The directory serves eight read-only tools. When someone asks a question, FES AI's backend calls one, checks the answer against the contract, saves it on the chat message and draws the cards from it. The same address is offered to people who use ChatGPT or Claude (`apps/v2/lib/connect.ts`).

FES AI already keeps small copies: a chat saves the results it showed, and a service request saves the company's name, phone and slug. Those record what someone saw or asked for. They are not a second directory.

## Problems in today's call

These affect every option that keeps the call (1, 2 and 5).

| Problem | Evidence | Effect |
|---|---|---|
| Dealer searches send a type the contract doesn't list | `convex/fes/tools.ts` tells the model `dealers-distributors`. The contract has `dealers-and-distributors` | By the contract, the directory should refuse the search |
| A brand search by city leaves out the ZIP | `find_by_brand` sends `near: { place }`. The contract requires `near.zip` | Same |
| Tests check the answers, not what we send | `tests/fes.test.ts`, `tests/fesTranscripts.test.ts`, `scripts/fes-contract-diff.ts` | Both mistakes above went unnoticed |
| No stable company id | The contract identifies a company only by `slug` | If a slug changes, a saved service request loses its link to the listing. Its name and phone survive |
| No coordinates on listing cards | `apps/v2/lib/fes-locations.ts` loads a company's full profile to place its pin | A 25-company map can take 25 profile lookups, which is 75 HTTP requests |
| Old MCP handshake | `convex/fes/client.ts` sends `initialize`, an acknowledgement, then the call. [The July 2026 MCP version removed that handshake](https://modelcontextprotocol.io/specification/2026-07-28/changelog) | [An old-style client fails against a server that only speaks the new version](https://modelcontextprotocol.io/specification/2026-07-28/basic/versioning), so a careless upgrade on the directory side would stop directory search |
| The sites don't link to each other from our side | Every company comes with a `url`. No card or profile in `components/thread/fes/` shows it | Nobody can get from chat to the public page |

The first two were confirmed by running our real tool code against the recorded contract. The live endpoint was not called.

## Who should own which facts

One rule: **if the fact would still be true after a workspace is deleted, it belongs in the directory. Otherwise it belongs in FES AI.**

| Fact | Owner |
|---|---|
| Companies, locations, brands, who services what, coverage | Directory |
| Equipment models, part numbers, which manuals exist and where | Directory. It already has `EquipmentModel` and `Part` tables, empty on Dec 22 |
| Chats, workspaces, members, uploads, connected accounts | FES AI |
| Service requests, orders, a workspace's own equipment | FES AI |
| Manufacturer locator answers, a search index over manuals | FES AI may keep a copy that expires and can be rebuilt. The locator's 24 hour cache already works this way |

For backlog items 60 to 66, this means the new data work should produce proposals for the directory, in its categories and with its evidence fields. It should not start a second public catalog in Convex.

## The options side by side

Cost here is relative. **Small** is a few pull requests with no data moved. **Medium** is work in both repos, or a new job that has to keep running. **Very large** is rebuilding one product's backend and moving its data. There are no time estimates, because the directory side has not been sized.

| | 1. Keep the call, harden it | 2. One front door, two backends | 3. Merge the directory into FES AI | 4. Merge FES AI into the directory | 5. Keep a copy in Convex |
|---|---|---|---|---|---|
| **User experience** | As today: two sites that don't mention each other | Feels like one product. Crossing over is a full page load | One site. Public pages would live in an app that is invite only today | One site. Everyone signs in again | As today, with faster lookups. Can show an old fact |
| **Data ownership** | Clear. Corrections have nowhere to go | Clear. Corrections have a path back | One owner, FES AI | One owner, the directory | Directory on paper, two copies in practice |
| **Auth** | One server key. No shared accounts | Same, plus a separate key if corrections are ever sent automatically | Clerk only. Directory accounts must move | Better Auth only. FES AI accounts must move | One server key |
| **Cost to build** | Small | Small to start, medium with corrections | Very large | Very large | Medium |
| **Risk** | Contract drift, and search stops when the directory is down | Same, plus a review queue someone has to work | License, search ranking, two systems during the move | Rebuilds the part that works, and moves private chats | Stale or removed listings still showing, label rules in two places |

## Option 1: keep the call, harden it

Fix the problems above and change nothing else.

**Migration sketch**

1. **This repo:** send the contract's dealer type. For a brand search with only a city, turn the city into a ZIP, or use the `state` filter the contract already has. Add a test that checks everything our tools send against the contract's input schemas.
2. **Directory:** add a stable `id`, card coordinates and card hours, plus a clear "moved" or "removed" answer for old slugs. Remove nothing. Our parser already accepts card coordinates and hours. Regenerate the contract, copy it here and run `fes-contract-diff.ts`.
3. **Directory, then this repo:** the directory serves the old and new MCP versions side by side, which [the spec allows](https://modelcontextprotocol.io/specification/2026-07-28/basic/versioning). Then FES AI moves to the new version, and a lookup drops from three requests to one.
4. **Both:** give FES AI its own key and hourly allowance. The app already supports a key (`FES_DIRECTORY_MCP_TOKEN`, optional today). The public limit was 1,000 calls an hour per address on Dec 22. **Assumption:** many FES AI users share a few server addresses, so they share that limit.

**Undo:** revert the one pull request. Nothing has moved.

**The catch:** it fixes the plumbing and leaves two products that ignore each other.

## Option 2: one front door, two backends

Option 1, plus links both ways and a way to send corrections back.

**Migration sketch**

1. **Do option 1, steps 1 and 2.**
2. **Chat to directory:** show "View in FES Directory" on listing cards and profiles, using the `url` we already receive.
3. **Directory to chat:** add "Ask FES AI" to company and brand pages. FES AI can already open with a drafted question from `/?text=` (`apps/v2/lib/share-target.ts`), so a first version needs no change here. Put only the company, brand and ZIP in the link, never a person's own words. While FES AI is invite only, most visitors will land on the request-access page, so word the link as a beta or hold it until the app opens.
4. **Corrections, by hand first:** FES AI saves a suggestion with the company, the field, the new value, who says so and the proof. A directory admin works through the list and enters what checks out, with its source.
5. **Corrections, sent automatically (needs David):** [BRIEF.md](../BRIEF.md) says FES AI never writes directory production data, so this step waits for him to change that rule. It would use a separate endpoint and key and only ever create unpublished candidates. It must not go on `/mcp/fes`, because our `/connect` page promises that address is read-only.
6. **Accounts, only if needed:** if Service Companies should manage their listing from FES AI, link the two accounts with OAuth. Both [Clerk](https://clerk.com/docs/guides/configure/auth-strategies/oauth/scoped-access) and [Better Auth](https://better-auth.com/docs/plugins/oauth-provider) can act as the provider.

**Undo:** each step stands alone. Links can be removed and the suggestions list can be ignored without touching either database.

**The catch:** someone has to review the suggestions. If nobody does, step 4 is a dead end.

**Not needed now: one address or one sign-in.** [Vercel can serve two projects from two repos under one domain](https://vercel.com/docs/microfrontends), with a full page load between them, so this stays possible later without merging code. Shared sign-in is harder. Clerk is set up on `ai.fes.directory` ([LAUNCH.md](../LAUNCH.md), step 2), and [moving it to the root domain](https://clerk.com/docs/guides/development/deployment/changing-domains) means new DNS records, certificates, a new key and a new token issuer, with possible downtime. The directory would also have to switch from Better Auth.

**The directory could also embed the chat.** Not yet: chat needs a beta seat, and every anonymous question on a public page would spend our model budget.

## Option 3: merge the directory into FES AI

Convex becomes the only database and this repo serves the public pages.

**Migration sketch**

1. Recreate the directory's tables in Convex, including about 116,000 rows of ZIP, county and city lookups.
2. Rewrite the label, coverage and search rules, and test them against the recorded transcripts until the answers match.
3. Rebuild the public pages, admin screens and import jobs here without any Dirstarter code.
4. Read from Convex and compare every answer with `/mcp/fes` until they agree.
5. Move directory accounts from Better Auth to Clerk. **Assumption:** there are few. Nobody has counted them for this file.
6. Keep every public address working, including `https://fes.directory/mcp/fes`, then retire Postgres.

**Undo:** possible until step 6, by switching reads back to `/mcp/fes`.

**The catch:** [Dirstarter's license](https://dirstarter.com/license-policy) says any repo containing its code must stay private, and this repo is public. So this is a rebuild, not a move. If page addresses change, [Google says to expect ranking to fluctuate, for a few weeks or more on a medium-sized site](https://developers.google.com/search/docs/crawling-indexing/site-move-with-url-changes).

**Size is not the obstacle.** Convex allows [32,000 documents scanned per query](https://docs.convex.dev/production/state/limits), and the directory has a few hundred companies.

## Option 4: merge FES AI into the directory

Chat, workspaces, requests and orders move into the directory's app and Postgres.

**Migration sketch**

1. Recreate 68 Convex tables in Postgres and rewrite the backend, including live updates, streaming replies and scheduled jobs.
2. Move accounts from Clerk to Better Auth. [Its guide says the move ends every active session](https://better-auth.com/docs/guides/clerk-migration-guide). Keep the Clerk user ids, because our rows are keyed by them.
3. Copy chats, files, saved model keys and locked chats. Locked chats stay unreadable to us, so they can only be copied as they are.
4. Freeze FES AI, copy the last changes, switch over and keep the old app read-only for a while.
5. Move the code to a private repo, since it would now sit with Dirstarter code. Keep the MIT notice.

**Undo:** hard after step 4, because new chats would exist only in the new system.

**The catch:** it rebuilds the larger, working half in order to sit next to the half that is easy to call.

## Option 5: keep a read-only copy in Convex

The directory stays the owner. FES AI reads its own synced copy.

**Migration sketch**

1. **Directory:** add a read-only tool that lists what changed or was removed since a given time.
2. **This repo:** a scheduled job applies those changes to new tables. [Airbyte can also stream into Convex](https://docs.convex.dev/production/integrations/streaming-import-export), but that connector is in beta.
3. Rebuild the label, coverage and distance rules here, and test them against the directory's answers.
4. Compare a sample every night and raise an alert when they differ.

**Undo:** switch reads back to `/mcp/fes` and drop the tables.

**The catch:** a corrected or removed listing stays visible until the next sync, and the honesty rules live in two codebases. That is what the Dec 22 decision set out to avoid.

## What would change the pick

- **Lookups are still the slow part of an answer** after option 1. Backlog item 69 measures this. Then add option 5 as an expiring cache, with the directory still the owner.
- **The directory no longer uses Dirstarter code** and one team runs both products. Then option 3 is worth pricing.
- **Directory outages keep breaking chat.** Then show the last good answer with its date.

## What was not checked

- The live directory. This run may not pull production data, so its numbers are from Dec 22 and its behavior is from the recorded transcripts.
- How the directory really responds to the two bad searches. The contract says it should refuse them.
- How long a lookup takes in production.
- How many directory accounts exist, and how much search traffic its pages get.
- Whether the directory's MCP library can serve both protocol versions.
- The "request network contract" named in backlog item 17. It is not in this branch.

## Follow-up work

| What | Where | Backlog item |
|---|---|---|
| Fix the two bad searches and test what we send | `packages/backend/convex/fes/tools.ts`, `packages/backend/tests/fes.test.ts` | 57 |
| Speak both MCP versions. User-added MCP servers have the same old handshake | `packages/backend/convex/fes/client.ts`, `packages/backend/convex/inference/mcp.ts` | 56, 57 |
| Show the directory link on cards and profiles | `apps/v2/components/thread/fes/` | 58 |
| Stable id, card coordinates and hours, moved or removed answers, both MCP versions, FES AI's own allowance | Directory repo | 57 |
| Save suggested corrections for an admin to review | New Convex table (schema owner: workspace-shapes) and a small form | 41 |
| Aim new industry data at the directory | Design of items 60 to 66 | 60 to 66 |

## Outside sources

All read on Dec 26, 2026.

| Page | Used for |
|---|---|
| https://modelcontextprotocol.io/specification/2026-07-28/changelog | The handshake was removed |
| https://modelcontextprotocol.io/specification/2026-07-28/basic/versioning | Which old and new clients and servers work together |
| https://clerk.com/docs/guides/development/deployment/changing-domains | What changes when Clerk's domain moves |
| https://clerk.com/docs/guides/configure/auth-strategies/oauth/scoped-access | Clerk as an OAuth provider |
| https://better-auth.com/docs/plugins/oauth-provider | Better Auth as an OAuth provider |
| https://better-auth.com/docs/guides/clerk-migration-guide | Moving from Clerk ends active sessions |
| https://dirstarter.com/license-policy | Repos with Dirstarter code must stay private (policy dated Dec 21, 2026) |
| https://docs.convex.dev/production/state/limits | Query limits |
| https://docs.convex.dev/production/integrations/streaming-import-export | Airbyte import into Convex, beta |
| https://vercel.com/docs/microfrontends | Two projects on one domain |
| https://developers.google.com/search/docs/crawling-indexing/site-move-with-url-changes | Ranking changes after a move |
| https://docs.developer.yelp.com/docs/yelp-ai-api | Yelp offers its listings to other assistants through an API |
| https://press.thumbtack.com/announcements/thumbtack-partners-with-openai-to-power-home-services-in-chatgpt/ | ChatGPT to use Thumbtack's existing APIs (announced Oct 7, 2025) |

## The pick

**Option 2: one front door, two backends. FES AI calls FES Directory, and they don't merge.**

The directory owns every public fact. FES AI owns every private one. Start with the fixes in option 1, then add the links, then the hand-reviewed corrections list.

**Why:** the two products do different jobs for different people. One is public pages that anyone can open, and the other is private work behind a sign-in. The call between them already works, and its faults are small and listed above. Either merge means rebuilding a whole product, for a result that links and a corrections list get most of the way to. A copy brings back the two sets of label rules we chose to avoid. Keeping the directory separate also lets the same data serve ChatGPT and Claude users, which is how [Yelp](https://docs.developer.yelp.com/docs/yelp-ai-api) and [Thumbtack](https://press.thumbtack.com/announcements/thumbtack-partners-with-openai-to-power-home-services-in-chatgpt/) work with outside assistants.
