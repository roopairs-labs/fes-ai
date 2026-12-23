# FES AI architecture

Read `BRIEF.md` first. Research behind each choice is in `research/`.

## The pieces

```
apps/v2 (Next.js, FES AI web app)  <-- websocket -->  packages/backend (Convex)
   home = chat                                           inference/stream.ts
   cards render from phases                              native FES tools ----HTTP (MCP JSON-RPC)----> fes.directory /mcp/fes
   company profile = side panel                          Composio v3.1 sessions --> connectors (Gmail, QuickBooks...)
   Settings: Models, Connectors                          industry connectors (packages/connectors) --> OEM locators, parts sites
                                                         per-user model keys (encrypted) --> OpenRouter
```

## Decisions

| # | Decision | Picked | Beat | Why |
|---|---|---|---|---|
| 1 | Where FES data and its rules live | fes.directory owns them. A new read-only endpoint `/mcp/fes` in fes-app serves the 8 tools in `research/fes-data-tools.md`, built from fes-app's existing coverage, profile and brand queries | Copying data into Convex; a second service in this repo reading Postgres | One owner for data and labels. No Dirstarter code in this public repo. fes-app already runs a rate-limited public MCP server |
| 2 | How the chat calls FES data | Native Convex tools in `stream.ts` (next to `getWeather`) that call `/mcp/fes` with a small typed client and save structured results as phases | Adding fes.directory as an ordinary MCP integration | Native tools skip the paid gate, the localhost block and the 16k text cap, and give typed data for cards. The model never types numbers, hours or labels into UI |
| 3 | How results render | One phase kind per FES result (`fes_listings`, `fes_company`, `fes_coverage`, `fes_brands`, `fes_compare`). Cards render from a renderer registry keyed by phase kind. The company profile opens as a new side-panel type `company` | Generative layout by the model | Exact data and buttons matter. A test checks the client phase union matches the backend one, since drift fails silently |
| 4 | Look | Map the Cursor x Roopairs tokens onto Whirl's existing CSS variables in `globals.css`, plus a few `--fes-*` extras. Inter + Geist Mono. Light first, dark kept working | A new component library | Every existing Whirl screen picks up the brand at once |
| 5 | Models | Per-user OpenRouter key, encrypted with the existing `crypto.ts` pattern, chosen at the model builder. Deployment key is an optional fallback. Direct Anthropic and OpenAI keys come later | Direct provider keys first | OpenRouter reaches every model through one code path Whirl already has |
| 6 | Connectors | Keep Whirl's Composio integration and move it to v3.1 sessions: user-facing curated catalog, identity check on callback, expiry webhook, org key injected at call time instead of stored per row | Our own OAuth per app | Already built and working; v3 is frozen |
| 7 | Industry connectors | `packages/connectors`: one typed module per site (request, parse, normalize), shared by native tools and an MCP server. Public pages directly; sign-in portals only under the user's own login; skip sites whose terms forbid it | Routing them through Composio custom toolkits | No per-call fee, FES data stays first-party |
| 8 | Dead weight | Delete waitlist, remotion, legacy, mobile apps, Kirkify, support agent. Billing stays off (no Autumn key) and is removed in a later pass | Keeping everything | Subtract before adding |

## Token contract (shared by every UI workstream)

| Token | Light | Use |
|---|---|---|
| page | `#F7F7F4` | background |
| card | `#F2F1ED` | cards, sidebar |
| card-hover | `#EBEAE5` | hover |
| card-03 | `#E6E5E0` | light pills and buttons |
| border | `#E2E2DF` | hairlines |
| ink | `#26251E` | text, the one dark button |
| text-sec | `#6E6D68` | second tone |
| text-mid | `#686862` | meta |
| text-ter | `#A3A39E` | decorative only |
| `--fes-green` | `#1A8656` | accent |
| `--fes-green-text` | `#177A4F` | links, open now |
| `--fes-green-tint` | `#E5EEE7` | map coverage |
| `--fes-warm` | `#F3EDE6` | notices |

Radius 4px cards, pills full. Weight 400, 500 on buttons. Headlines two-tone. One dark button per screen.

## Phase contract (FES tools)

Tool output shapes are the ones in `research/fes-data-tools.md`. Every item carries evidence `{label, assertedBy, source, sourceUrl, seenAt}`. Coverage is `covered | edge | not_listed | unknown`. Hours are either as published or "Hours not confirmed".
