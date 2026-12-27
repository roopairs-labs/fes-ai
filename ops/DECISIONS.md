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
- 2026-12-27 Captain: every crew checkout installs a pre-push hook that refuses pushes to main (board/install-guard.sh); rule added to CREW.md. Why: main deploys to production and its branch protection could not be confirmed from here.
- 2026-12-27 Captain: charged-spend cap of $1 set on this Captain and its crew. Why: the org's no-credits switch is not enabled, and machine time past the plan's included minutes would bill credits; the cap stops the crew if any credit spend starts.
- 2026-12-27 Captain: four standing review desks (two per model) review PRs built by the other model and post a verdict tied to the head commit; the Captain merges on green CI plus PASS at that head. Why: AGENTS.md merge rule, without a Captain round trip per review.
- 2026-12-27 David (via Aside, 06:28 UTC): stop order. Commit, push, draft PRs, start no new threads. Why: Claude refusals and weekly usage falling fast. Replaced at 06:32 UTC.
- 2026-12-27 David (via Aside, 06:32 UTC): tested work may go to main and production for this repo, in small batches, through one release owner thread; no further sign-off. Changes that delete or rewrite data, weaken access checks or open up sign-in stay in a PR for David. Why: get tested work live tonight.
- 2026-12-27 David (via Aside, 06:33 UTC): everything runs on Claude Opus 5.6 Max; about 12 threads with at most 2 subagents each; reviews by a different thread. Why: Fable hit its weekly cap and about 50 threads at once drew refusals.
- 2026-12-27 Captain: FESA-53 is the release owner. It alone merges into fes/cloud-integration, so the branch holds still while a release is in flight, and it takes over ops/**. Why: board pushes during a release would restart its CI.
- 2026-12-27 Captain: first group is FESA-4, 16, 22, 23, 35, 38, 43, 44, 47 with review desks FESA-51 and FESA-52. Why: code already pushed, or a fix with a confirmed failing case.
- 2026-12-27 Release owner (FESA-53): release PRs into main use merge commits, never squash. Why: main and fes/cloud-integration then share one history, so the next release PR shows only new work.
- 2026-12-27 Release owner (FESA-53): the smoke test runs signed out only, so changes behind sign-in are proven by the tests and review in their PR, and each release note says what production did not verify. Why: no test accounts, no messages and no form submissions in production.
- 2026-12-27 FESA-4 (fes-ai#2): A separate test file for each store, instead of the original shared one: the two changes belong to different threads, so each PR can land on its own.
- 2026-12-27 FESA-46 (fes-ai#8): An image needs both sides to agree. Storage's own type decides, and a file the message doesn't call an image keeps the cap as it did before.
- 2026-12-27 FESA-46 (fes-ai#8): Older inline files keep the old check. There is no stored file to measure, and refusing them would break replies in old chats.
- 2026-12-27 FESA-4 (fes-ai#4): No ports beyond the seat check: nothing else on the branches is missing from `main`.
- 2026-12-27 FESA-4 (fes-ai#4): Rollback and unfinished upload work is described, not merged: the brief asked for that.
