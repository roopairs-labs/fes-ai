# Decisions

One line each: when, who, what, why.

- 2026-12-26 Aside (for David): integration branch `fes/cloud-integration` created from main; cloud crews never touch main.
- 2026-12-27 Captain: launched 47 crew threads (24 Fable 5.2, 23 Opus 5.6, all Max, cloud) plus 4 review desks. Why: kickoff asked for 40+ within 15 minutes.
- 2026-12-27 Captain: Max reasoning on Fable 5.2 and Opus 5.6 only, per this Captain's AGENTS.md. Why: David's instruction for this run; replaces the usual High ceiling and mixed-family rule here.
- 2026-12-27 Captain: path ownership lives in a registry in the Captain's artifacts (board/OWNERS.md, board/claims/, board/roster.json); first claim wins, other threads send the owner a request. Why: 47 threads cannot route every path question through the Captain.
- 2026-12-27 Captain: single owners of shared files: workspace-shapes (schema.ts, validators.ts, shared types), ci (every package.json, bun.lock, ci.yml), ops-board (ops/**). Nobody touches deploy workflows. Why: AGENTS.md collision rule.
- 2026-12-27 Captain: ops/** bookkeeping is pushed straight to fes/cloud-integration by the ops-board thread only; everything else goes by PR with CI and a cross-model review. Why: the board has to stay current and holds no product code.
- 2026-12-27 Captain: items 4 to 9 sit under one lead thread (workspace-shapes) with six item threads; item 39 split into three connector threads; item 44 held until the rest reports. Why: backlog guidance on overlap, and width.
- 2026-12-27 Captain: schema changes are additive and backward compatible only. Why: main is production and the integration branch must stay mergeable into it.
- 2026-12-27 Captain: no live calls to paid or metered services, connected or not (search and scrape connectors, model providers, Composio, Zinc, map tiles); tests use doubles and fixtures. Why: hard limit on spend, orders and outbound messages.
- 2026-12-27 Captain: high-impact security findings in code that is live on main are held privately in the Captain's artifacts, not pushed to the public repo; low and medium issues land as plainly worded fixes. Why: the repo is public and main is production.
- 2026-12-27 Captain: research and bookkeeping threads run on small or medium machines. Why: machine time draws the plan's included minutes; past them it would bill credits.
