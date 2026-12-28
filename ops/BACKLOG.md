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
39. **Connectors.** Ecotrak (MCP and External API), ServiceChannel v3 REST. An integration plan for each. Research only, no accounts. E39c (Makini) is closed (Dec 27, 2026): David dropped it, "we don't have a contract with Makini... So we don't need Makini."
40. **FES AI and FES Directory.** Merge, or one calls the other. Options and a pick.
41. **Coverage data.** FES Directory has thin service-area data (every coverage answer reads "Coverage not confirmed"). A plan to get confirmed coverage.
42. **Docs.** Developer onboarding, runbooks, refreshed architecture diagrams.
43. **Beta feedback loop.** In-app feedback and an instrumentation plan. No new paid vendors.
44. **30-day roadmap.** Written last, from everything above, sequenced.

---

# Priority update from David (Dec 26, 10:15 PM)

David's words, summarized: work on what can be decided objectively from standards and docs, without needing his opinion. Value first, not busywork. Staff in this order:

- **P1, objective and staffed first:** sections F (Clerk and permissions), G (Convex data layer), H (connectors and MCPs), all in-flight work (items 2, 7, 10 to 20), and testing (21 to 25, 31, 33 to 35).
- **P2:** section I (industry data foundations). This is where the product becomes fast and industry-specific.
- **P3:** anything that needs David's taste (new screens, copy, positioning). Do not build these on guesses. Write a short options doc with one pick under `docs/fes/cloud/decisions/` and move on. Items 4 to 6, 8, 9 are built only to the decisions already written above; open design questions become options docs.

Use current official docs for every vendor (Context7, the vendor's own docs and source). Compare with the pinned version in `bun.lock`.

## F. Clerk and permissions
45. **Clerk capability audit.** Everything Clerk offers against what the app uses today: Organizations, roles and custom permissions, invitations, verified domains, session token claims, webhooks, MFA, passkeys, enterprise SSO, impersonation, user and org metadata. Recommend, then implement the no-regret ones.
46. **Clerk organizations and workspace membership.** One source of truth, webhook sync, pending and removed states, invite expiry and replay. Tests for each.
47. **Permission matrix as code.** One table of role by action by module, enforced server-side in Convex, with a generated test for every cell.
48. **Sessions and the user mirror.** Production tokens carry no email or name claims, so email comes from the `clerkUsers` mirror. Verify the design; make the webhook signature-checked, idempotent and replay-safe.

## G. Convex data layer
49. **Schema and query review.** An index for every query path, no full scans, pagination everywhere, validators on every function, internal versus public functions, all per `_generated/ai/guidelines.md`. Fix what is wrong.
50. **Data model against the product direction.** Workspaces, modules, sharing, pooled usage, audit log. List the gaps; write migrations with backfill and tests.
51. **Function inventory.** Every public function with its auth check, argument validators and rate limit, as a table in docs. Close the holes.
52. **Jobs and retries.** Scheduled jobs, idempotent actions for orders and requests, file storage lifecycle.
53. **convex-test coverage.** Near-complete for membership, procurement, serviceRequests and sharing.

## H. Connectors and MCPs
54. **Composio end to end.** Connect, pin an account, disconnect, personal versus workspace connections, tool router settings, the 25-server cap. Contract tests on recorded fixtures. Clear errors.
55. **Connector catalog.** "Connect anything": browse, search, connect, status, reconnect, empty states (`fes/integrations-empty`).
56. **Custom MCP servers.** Add-your-own flow, OAuth listener origin, egress hardening. Tests and docs.
57. **First-party MCPs.** The fes.directory MCP (`/mcp/fes`, 8 tools): contract tests and a good in-chat experience. Plan the connect flow for the Roopairs Agent Gateway and the Field Service MCP as connectable servers, from public metadata only, no credentials.
58. **Tool result rendering.** Consistent cards for companies, parts, orders, requests and maps.
59. **Connector reliability.** Timeouts, retries, partial-failure messages, per-host rate limits, caching.

## I. Industry data foundations
Ground rule for this whole section: a source is fetched by code only when its robots.txt and terms allow it. Several manufacturer locators ban automated access. Record the verdict before any fetch. Research and design are always fine. No bulk downloads in this run.

60. **Domain model.** Equipment types, brands, manufacturers, models, parts, manuals, service companies, reps, distributors, coverage. Stable ids and a source for every fact. Align with FES Directory's taxonomy instead of inventing a second one.
61. **Source registry.** Every data source: owner, URL, what it holds, robots and terms verdict (allowed, needs permission, banned), refresh cadence. Fetch code refuses any source not marked allowed.
62. **Manufacturer sweep.** The top 100 food equipment manufacturers, one subagent each: what they publish (service locator, parts lists, manuals, spec sheets, API or partner program), the terms verdict, and who to ask for a data partnership. Output is registry rows plus a doc.
63. **Service company sources.** Trade associations, license boards, manufacturer authorized-service lists: verdicts and a plan.
64. **Parts data plan.** Which distributors and catalogs offer feeds, APIs or partner programs, and which ban scraping. How to cross-reference part numbers to models. One pick.
65. **Manuals library.** Pipeline from PDF manuals and spec sheets to parsed model numbers, parts lists and error codes, indexed and answered with citations. Build it against a handful of documents whose terms permit, with tests. Storage and cost design.
66. **Ingestion framework.** One adapter interface: fetch, parse, normalize, dedupe, provenance, review queue. Fixtures, safe re-runs, one reference adapter end to end on an allowed source.
67. **Ordering connectors.** A common interface for parts ordering (cart, quote, order status) beyond the current Zinc integration. Sandbox only. Research which distributors offer ordering APIs.
68. **Work-order connectors.** Read and manage work orders from third-party systems (ServiceChannel, Corrigo, Ecotrak, Fexa and similar) through MCP: one common work-order shape, a mapping per system from public API docs, synthetic fixtures. A private Field Service MCP build with 19 connectors exists outside this repo; design to plug into it, do not rebuild it.
69. **Speed.** A latency budget per answer, precomputed lookups (ZIP to nearby companies, brand to authorized service), caching, streaming. Measure, then fix.
70. **Industry question set.** Extends item 33 by data type: who services X near a ZIP, the part number for model Y, what error code Z means.

## Left for after launch (from unfinished branches, FESA-91, Dec 28)
Each branch is pushed and has no pull request. All of them are from Dec 27, so compare with fes/cloud-integration before you build on one.

- **Audit log page** (fes/cloud/workspace-shapes-17). Settings > Workspace shows owners and admins who changed what. New feature. Built and tested in Chromium; the access and isolation tests still have to run with it.
- **A missing permission on a custom server** (fes/cloud/custom-mcp-16). The server's row says a tool needs another permission, and Reconnect asks for it. It adds a stored field, conflicts with fes-ai#467, and was never tried in a browser. Chat already says in plain words that a permission is missing.
- **Summaries of very long chats** (fes/cloud/schema-query-review-13). Today a summary leaves out attached files, even their names, and the part of a chat that no longer fits isn't summarized at all. It changes what every reply sends to the model, so it needs its long run on a local backend again.
- **Daily limits for voice input, summaries and titles** (fes/cloud/metering-limits). The message says "tomorrow" where it could give the time, "Regenerate title" says nothing at the limit, and a summary that failed still counts. Few people get near 100 recordings or titles a day.
- **App connections nobody finishes** (fes/cloud/integrations-13). Closing the window halfway leaves an account at Composio until the person tries again or removes the app. The branch deletes it after 40 minutes. It comes after fes-ai#500 and fes-ai#508, which change the same files, and needs a second reader.
- **`motion` 12 to 15.** The old version can bring an icon back invisible. Nobody has tried the new one here. The rest of the package page on fes/cloud/dependencies is out of date.
- **Email guests.** One outside person in one chat, without a seat. Its table is in the schema since fes-ai#24 and nothing uses it yet.
- **Research and audits, most of them unfinished.** Documents only, one branch each under fes/cloud/: positioning, competitors, monetization, beta-feedback, fes-ai-directory, repo-map, dev-docs, branch-census, connector-ecotrak, connector-servicechannel, connector-makini, a11y, error-handling, perf-hygiene, cleanup.

## J. Added during the run
71. Standard email invites (top priority, David, Dec 26 10:55 PM). Owners: FESA-23 and FESA-44. Replaces the link-only invite.
72. Accounts audit against the standard SaaS rule: sign-up, sign-in, password reset, email change, sessions, invites, members and roles, removing people, ownership transfer, workspace settings, personal settings, notifications, billing, deleting an account. Owner: FESA-55. Leads sections F and G; clear fixes are staffed from it.
Chat: leaving one chat can leave a Stop button on the next one, or hide its question form. Small, there before fes-ai#212, and it clears when you open the chat again. Cause, a tried patch and a browser check: handoffs/FESA-46/leaving-a-chat/README.md. No owner. (FESA-46)
Phone: the page can end up 8 px to the left. `main` in app-shell.tsx is `overflow-hidden`, which a script can still scroll, and the hidden page in page-slide.tsx sits 8 px to the right of it (globals.css, `.t-page-slide`). Seen in 6 of 12 phone pictures in Chromium and WebKit when Playwright clicked; not when it tapped and typed, so a person may never meet it. `overflow-clip` on `main` should stop it; not tried. Low. No owner. (FESA-46)
Chat: a server added by hand can't be tagged with `@`, because `useMentionableIntegrations` (apps/v2/lib/integrations.ts) lists store installs only. No owner. (FESA-60)
Chat: when a first lookup misses a company and a second one finds it, "No exact match for that company in FES Directory." stays above the card. Drawn in apps/v2/components/thread/fes/renderers.tsx. Picture: renders/FESA-60/directory-profiles/found-on-second-try-desktop-light-after.png. No owner. (FESA-60)
FES Directory: every lookup sends three requests of about 130 ms each (packages/backend/convex/fes/client.ts). The live server also answered a lookup sent as one request, but that one was refused, so a real answer still has to be tried. No owner; FESA-59 knows. (FESA-60)
fes.directory's llms.txt names only the 3-tool server at /mcp, not /mcp/fes. Outside this repo. No owner. (FESA-60)
Live pages and charts: when the first integration read goes on their allowed list, its answer needs the label chat already gives (`frameIntegrationData` in packages/backend/convex/inference/dataFrame.ts). Nothing to do before that. No owner. (FESA-60)
Docs: the comment on `appointOwner` (packages/backend/convex/membership/accountEvents.ts:34) says to add `--prod`. In a checkout linked to a local database that runs against the local one without saying so. No owner. (FESA-60)
Custom MCP servers: when a server's own error text is cut in the middle of an emoji, saving it fails, so that failure isn't recorded. The cuts are `.slice(0, 300)` in packages/backend/convex/mcpServers.ts and connectors/rows.ts, and `redacted.slice(0, maxLength)` in inference/mcpDiagnostics.ts. `wholeText` (fes-ai#264) around each one fixes it. Very rare, and from reading the code only. No owner; FESA-58 has the files. (FESA-60)
Chat: on the free tier, a scanned PDF goes to the model as a raw file when the person picked Auto or Heavy. `getRequestForStream` (packages/backend/convex/inference.ts, `nativeFiles`) goes by the picked model, but the Free model runs, and it doesn't take files. Seen on a local backend at release 24: with Auto picked the request to openai/gpt-5.4-nano had the file, with Fast picked it had the note. OpenRouter's docs say it then reads the PDF with mistral-ocr at $2 per 1,000 pages, billed to whoever's key it is. Free files stop at 1 MB, so it's cents, but the file goes again with every later message. Fix: work out `nativeFiles` from the model that runs, in the second read. No owner. (found by FESA-56, noted by FESA-46)
Models: OpenAI shuts down gpt-5.4-nano on April 1, 2027 and names gpt-6-luna as its replacement (https://developers.openai.com/api/docs/deprecations). It's the app's Free model: `MODEL_IDS.Fast` in packages/backend/convex/inference/billing.ts, also named in apps/v2/lib/models.ts and free-tier.ts. No owner. (FESA-46)
Before billing is switched on: after paying, the page can keep saying Free when Autumn is a few seconds behind. Try it once with a test card first; how to see it is in handoffs/FESA-46/less-javascript/README.md. It is the last of four follow-ups from the review of fes-ai#328. The other three are fixed in fes-ai#531 and fes-ai#532. FESA-45 knows; no owner yet. (FESA-46)
Left over from the December 27 branches, on purpose. Nothing in these is broken for people today, or the fix is too big for launch. (FESA-90)
- Keyboard: when a row goes away (a deleted chat, a removed member), the focus should move to the next row. The plan is handoffs/a11y/keep-your-place.md, no code yet. It watches the focus everywhere in the app, so it needs a calm week. No owner.
- Agents: let a read-only agent write documents. Built on fes/cloud/agents-12 (fcfae723), not tried in the browser. It loosens what "read-only" promises, so David decides first. No owner.
- Directory lookups: clearer words on what each directory tool is for, so the model picks the right one. On fes/cloud/tool-calls-7 (7c1dd2cd), not tested. It changes how answers come out, so it needs a graded run with a real model. Next steps: reports/FESA-38.md. No owner.
- Diagrams: a "Show as text" button. New feature, on fes/cloud/diagram-text (18c91773). No owner.
- Pictures: find a picture by its number only, and drop the old `prompt` argument. Clean-up of old code, on fes/cloud/chat-pictures-4 (deb99032). Nobody runs into it. No owner.
- Shared chats: show a company list as a card. Today the page says that one is left out (fes-ai#493). New card. No owner.
- Tests for the manufacturer locator: that Stop ends a lookup's waits, and that a lookup waiting for another chat's list keeps to its time limit. From note 1 in the review of fes-ai#400. No owner.
- Search: on a computer, Ctrl+K on the History page opens two search windows, one on top of the other. Only a link to /history gets there on a computer, because the sidebar has the same list. Both the sidebar and components/mobile/history-view.tsx listen for the shortcut. No owner. (FESA-91)
- Documents: a column width set by dragging is gone after a reload, because the document is saved as Markdown, which holds no widths. No owner. (FESA-91)
- Pricing, before paid plans are switched on: if billing never answers, the plan buttons stay off without a word and there's no way to try again. From the review of fes-ai#531. No owner. (FESA-91)
- Custom servers: the keyboard's place is lost after Disconnect in a server's form, and after removing the last server in the "Connected" view. From reading the code, not tried. No owner. (FESA-91)
- The console's tool scan has its own sign-in page (packages/backend/convex/integrationScan.ts). It still says a link "has expired" when it was used, and has no viewport line, so it's tiny on a phone. fes-ai#560 fixed both for custom servers. No owner. (FESA-91)
- Members: on a computer, an owner or admin sees an email of about 42 characters or more on two lines. No owner. (FESA-91)
- Orders: on a phone, opening the purchase form again right after a refused send shows the "wasn't sent" message over part of it for a few seconds. No owner. (FESA-91)
- Documents: a phone number with its area code in brackets, "(555) 123-4567", still counts as two numbers when a person and FES AI change it at the same time. From fes-ai#586. No owner.
- Chat: tagging an app and asking a general question can still be answered from the model's own knowledge, without using the app (3 of 3 tries on the Free model). From fes-ai#547. No owner.
- Chat: in a local test with a made-up app connected, "My walk-in cooler is warm, what should I check?" was answered without its playbook, both before and after fes-ai#547. On the live site, at release 50, the playbook loaded 3 of 3 times. Whether an app was connected there isn't written down. No owner.
- Safety checks: detection of a report, and reading of an all clear, need broader regression coverage. A fix must keep real all clears working. Notes are in the Captain's artifacts. No owner. (FESA-74)
Phone: toasts are hidden behind the keyboard, so someone typing never sees "That didn't send" and the like. Checked at 79f168f4 in Chromium and WebKit with a made-up keyboard. A tested patch (one class in components/toaster.tsx, and a browser test) is in handoffs/FESA-46/hidden-toasts/. Offered to FESA-39; no owner yet. (FESA-46)
Browser tests: "a table's buttons are in front of the document" (apps/v2/e2e/documents/tables.e2e.ts:87, on a phone) fails now and then in WebKit. At least 4 of 12 tries failed here with four workers, and it needed a second try once on fes-ai#456. Likely cause, read in the code and not tried: a new document opens by itself only while its card is on screen and still being written (`useEffect` in components/thread/artifacts/document-card.tsx). The made-up reply is written at once, so the card can appear already finished, and `openLog` in the test then waits for a document that never opens. If so, `openLog` should press the card when nothing has opened, and a real reply is too slow to be affected. No owner. (FESA-53)
Before recording, analytics or billing is switched on: four follow-ups from the review of fes-ai#328. A locked chat opened before PostHog has started can be recorded (tested patch). Reloading a chat can send its title to PostHog (tested patch). "Choose plan" can be pressed before the prices are in, and says the plan isn't available. After paying, the page can keep saying Free when Autumn is a few seconds behind. All in handoffs/FESA-46/less-javascript/README.md. FESA-45 knows; no owner yet. (FESA-46)

Windows that stay open because something was typed (the agent form, a service request note, Add a memory): nothing says why Escape or a click beside them did nothing. Cancel or Close still works. (FESA-81)

Keyboard, Safari's engine: in the recovery key window, Tab sometimes rests for one press on a hidden guard inside the window before reaching the next button. It does not leave the window. (FESA-81)

Approval cards: a tool that only reads but gives back nothing usable says 'we couldn't confirm the result' and warns about running twice. Softer words need their own state on the card (from fes-ai#579).

From the walk through the whole app (FESA-89, Dec 28). Small things with no pull request.

- Orders: a bought order's History says "Waiting by <name>" for the person who asked. The one-line fix is on fes/cloud/walk-rest-c24 (49317d86), cut from fes-ai#225, and can open once that merges. No owner. (FESA-89)
- Service requests: after sending one, a button says "Start another job" where everything else says "request". No owner. (FESA-89)
- About page: signed in without a seat, the browser console shows a failed free-message check. What the person sees of it isn't settled. No owner. (FESA-89)
- Shared chats: when you continue your own shared chat, FES AI reads the "Hidden in shared chats" line in its earlier reply without being told the app wrote it. No owner. (FESA-89)
- Shared chats: on a shared page, pictures FES AI made come after all the other cards instead of where they were in the reply. From reading the code, not tried. No owner. (FESA-89)
- Approval cards: on a small phone, a reply that ends in a card can open with Approve below the screen and no jump-to-latest button, though scrolling reaches it. Seen in 4 of 16 runs in WebKit. No owner. (FESA-89)
- Approval cards: when a card can't go up because the app was removed or paused, the chat's step still says "Skipped <action>: not allowed right now", which doesn't say what happened. fes-ai#608 fixes what the reply is told about it, not this line. No owner. (FESA-89)
- Locked chats: with your own OpenRouter key and the model picker on Auto, locking a chat moves it to the Free model. `defaultLockedModel` (packages/backend/convex/lockedPolicy.ts) takes the first cleared tier. No owner. (FESA-89)
- Documents: "Add to chat" puts the document's internal id in the message box and in the sent message (apps/v2/lib/composer-ingest.ts). No owner. (FESA-89)
- Documents: one that was edited and reopened twice before fes-ai#507 may still read "$$ $$" where its checklist boxes were. From reading the code, not tried. No owner. (FESA-89)
- Chat: on free messages, a zip or program already in a chat is still sent raw to the free model. Not tried against the real service, and a fix should keep scanned PDFs. No owner. (FESA-89)
- Agents: with an agent chosen, "@" offers apps the agent can't use, and tagging one says "Couldn't reach" it though it's connected. A finished fix is on fes/cloud/walk-rest-e29 (9b864ef8). No owner. (FESA-89)
Chat: an app or page that FES AI finishes writing all at once, while its reply is still going, doesn't open by itself; its card has to be pressed. Stayed closed in 6 of 40 runs on integration. A patch, not tried: handoffs/tool-cards/one-piece-app-opens.patch. No owner. (FESA-90)
Integrations: after the list of connected apps fails to load, Try again does nothing and only a reload brings it back. Seen in Chromium. No owner. (FESA-90)
Home and documents: the incognito ghost, or a document card's label, may come back blank after a quick change and change back. Seen only on a test page, never in the app. On fes/cloud/icons-that-return; fes-ai#554 edited incognito-toggle.tsx. No owner. (FESA-90)
Agents: going from Agents to Integrations or Settings with the form open loses what was typed. From reading the code and an earlier audit, not tried. No owner. (FESA-90)
Documents: reloading while saving is still failing loses the typed text, which is kept in the tab only. Changing the window width while the document can't be read shows "couldn't load" until Try again. Both from fes-ai#603. No owner. (FESA-90)
Documents: a backslash typed straight after a web address is lost when the document is opened again. A known gap of fes-ai#542. No owner. (FESA-90)
Shared chats: the shared page has no heading, so a screen reader can't jump to its title. From reading the code. No owner. (FESA-90)
Share menu: it has no name, so a screen reader announces only a dialog. From reading the code. No owner. (FESA-90)
Diagrams: under repeated browser tests a diagram is now and then still undrawn after 15 seconds, on integration too, and by the code would then say it couldn't be drawn. Not seen by hand or live. apps/v2/lib/mermaid-sandbox.ts. No owner. (FESA-90)
Browser tests: leaving-a-chat.e2e.ts fails now and then when runs are repeated, because each test leaves a made-up reply going for a minute (3 of 30 in WebKit). With 20 seconds, 100 of 100 passed. No owner. (FESA-90)
Documents: with the network fully off, a document shows no sign that it's offline or that a line isn't saved yet. The line itself is kept and saved later. Aside's idea on release 73: "You're offline. Changes save when you're back." No owner. (FESA-1)
