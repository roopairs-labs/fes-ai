# FES AI cloud run backlog

Written by Aside for David on Dec 26, 2026. The Captain owns this file from here: split, merge, reorder and add items freely.

Rules live in the Captain's AGENTS.md and the crew's CREW.md. Short version: one owner per item, own branch `fes/cloud/<slug>` cut from `fes/cloud-integration`, PR into `fes/cloud-integration`, never touch `main`, never deploy, no secrets (public repo), no spend.

Every item starts by checking what is already built. Aside's notes below are from Dec 24 and may be stale. Where items overlap (4 to 9 especially), put them under one owner thread that agrees the shared shapes first, then fans out.

## A. Foundations (start these first, others read their output)
1. **Repo map.** `docs/fes/cloud/MAP.md`: how apps/v2, packages/backend (Convex), connectors and the fes.directory MCP fit, where each feature lives, how to run the CI steps. Short. Every other thread reads it.
2. **Mac-only branches.** 23 branches named `mac-backup/*` were pushed from David's Mac on Dec 26. For each: already in main (maybe reworked), or real missing work. Port real missing work as its own PR. Report in `docs/fes/cloud/mac-backup-reconcile.md`. `mac-backup/upload-*` style rollback work is never merged blindly.
3. **Branch census.** About 70 remote branches. Report which are merged, superseded or live. No deletions.

## B. Product (David's Dec 24 decisions; "planned, not shipped" as of then)
4. **Workspaces.** Business-first, Linear-style: a company, a brand, or an independent's personal workspace. Creator is admin. Usage pooled per workspace.
5. **Onboarding chat.** A chat that asks about the user's setup and reveals sidebar items. "Everything is modules."
6. **Modules.** Each module works alone or with others. Every feature is reachable by chat, by screen, or both. Per-member module access exists for Orders and Requests; generalize it.
7. **Chat sharing.** Chats are private by default and shareable. Sharing shares the whole history. One model for all audiences. A sharing slice exists (`fes/workspace-sharing`, `fes/workspace-sharing-next`) with a known open bug around matching the live owner's thread.
8. **Email guests.** An outside guest can be invited by email into one chat.
9. **Admin read of private chats.** Workspace admins can read private chats: labelled "You and workspace admins", read-only, audited.
10. **Invite sign-up copy.** `fes/invite-signup-copy` was reviewed and never merged. Rebase, verify, PR.
11. **Diagrams in Safari.** `fes/mermaid-sandbox` (sandboxed iframe, network-denying CSP). The WebKit fix was never verified. Verify in WebKit with Playwright and fix.
12. **Map.** Numbered result list with a right-side map (`fes/map`): pin clustering, lat/lng in the list contract.
13. **Manufacturer locator.** `fes/connectors-wired`. Verify end to end. Only sources the repo docs list as allowed. Respect robots and terms; no scraping of sites that ban automated access.
14. **Agents layer.** Saved recipes (goal, skills, tools, permissions, trigger). See `fes/agents`, `fes/agents-security`. Status, then the next slice.
15. **Bring your own key or plan.** See `fes/byok`. Status, then the next slice.
16. **Orders.** Hardening and recovery paths. Sandbox only. No real orders or charges.
17. **Service requests.** End to end against the fes.directory request network contract, with tests.
18. **Free-tier caps and metering.** Pooled workspace usage, clear limits, clear messages.
19. **Integrations.** Composio connect page and account pinning: tests and gaps.
20. **Uploads.** Lifecycle, ownership and limits. `fes/upload-lifecycle-rollback` is never merged.

## C. Quality
21. **Authorization review.** Every Convex function checked for: visitor, pending member, removed member, active member, member of another workspace. Each finding ships with a failing test, then the fix.
22. **Workspace isolation tests.** A suite that proves one workspace can never read or change another's data.
23. **Prompt-injection and egress red team.** Chat egress, MCP egress, tool grants. Findings need a running repro.
24. **Browser tests.** Playwright suite for core flows in Chromium and WebKit. Signed-out paths first; signed-in paths with test doubles if no keys are present.
25. **Coverage gaps.** Find the biggest untested areas (membership, procurement, serviceRequests first) and fill them.
26. **Accessibility.** Keyboard, focus, contrast, light and dark.
27. **Mobile.** 375, 768 and 1024 widths.
28. **Long-session hygiene and performance.** Listeners, timers and observers torn down; bundle size.
29. **Error handling.** Every error a person can understand, front and back.
30. **Dependencies.** Pinned versus current for Convex, Clerk, AI SDK and Next; upgrade risks. Report first, upgrades as separate PRs.
31. **CI.** Speed, flaky tests, add a WebKit job.
32. **Cleanup.** Dead code and slop, area by area, no behavior change, small PRs.

## D. Answer quality
33. **Graded question set.** 200 or more real questions (example: "who repairs Hobart dishwashers near 94538") with a grader. Run what can run offline. Report where answers are weak.
34. **Persona and system prompt.** Short answers: one to three picks, why, next step. No em dashes. Regression tests.
35. **Tool-call behavior.** No duplicate calls in a turn, nearest-first by ZIP. Tests.

## E. Research and planning (files under `docs/fes/cloud/`, each ends with one pick)
36. **Competitors.** Managed repair networks and facilities software. What to copy and what to avoid.
37. **Monetization.** Parts, equipment and service leads. A simple model with numbers.
38. **Positioning.** "AI FM, the first agentic FM" for restaurant equipment. Messaging and landing copy options. Keep other companies' brand names out of the product name and copy.
39. **Connectors.** Ecotrak (MCP and External API), ServiceChannel v3 REST, Makini. An integration plan for each. Research only, no accounts.
40. **FES AI and FES Directory.** Merge, or one calls the other. Options and a pick.
41. **Coverage data.** FES Directory has thin service-area data (every coverage answer reads "Coverage not confirmed"). A plan to get confirmed coverage.
42. **Docs.** Developer onboarding, runbooks, refreshed architecture diagrams.
43. **Beta feedback loop.** In-app feedback and an instrumentation plan. No new paid vendors.
44. **30-day roadmap.** Written last, from everything above, sequenced.
