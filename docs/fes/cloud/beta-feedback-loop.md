# Beta feedback loop (partial)

**Status: partial. Work stopped on Dec 27, 2026 (UTC) before the design was written. This file holds the inventory and the gaps found so far. It has no feedback design, no build slice and no pick yet.**

Code was read at commit `e0aac3d`. Each claim is one of two kinds:

- **Checked.** The cited lines were opened and say this.
- **Reported.** A research helper reported it and nobody has re-checked it. These are marked "(reported)".

Backend paths are under `packages/backend/convex`. Findings that the run's security rule keeps out of this public repo are with the Captain.

## What sends data today

All of it comes from Whirl. Each destination stays silent until its variables are set. `docs/fes/LAUNCH.md` section 7 lists all three as optional. This file does not establish which ones are set in production.

| Destination | Switched on by | Code |
|---|---|---|
| PostHog, browser | `NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN` | `apps/v2/lib/posthog.ts` |
| PostHog, backend | `POSTHOG_PROJECT_TOKEN` | `posthog.ts` |
| Axiom | `AXIOM_TOKEN` and `AXIOM_DATASET`, set separately on Vercel and Convex | `apps/v2/lib/axiom/server.ts`, `axiom.ts` |
| Braintrust | `BRAINTRUST_API_KEY` | `braintrust.ts` |

### Backend events (PostHog)

Names and lines are checked. The full trigger and property list for each event is not done.

| Event | Where |
|---|---|
| `signup_completed` | `clerk.ts:205` |
| `first_chat_sent` | `messages.ts:818`, through `funnel.ts` |
| `free_limit_reached` | `inference/stream.ts:628`, through `funnel.ts` |
| `plan_purchased` | `funnel.ts:183`, only with `AUTUMN_SECRET_KEY` |
| `free_overload_throttled` | `inference/stream.ts:664` |
| `free_tier_cap_reached` | `inference/stream.ts:711` |
| `weather_fetched` | `inference/stream.ts:950` |
| `chart_rendered` | `inference/stream.ts:1025` |
| `mcp_tool_called` | `inference/stream.ts:1059` |
| `skill_loaded` | `inference/stream.ts:1085` |
| `integrations_suggested` | `inference/stream.ts:1125` |
| `question_form_shown` | `inference/stream.ts:1151` |
| `chat_history_searched` | `inference/stream.ts:1175` |
| `image_paint_started` | `inference/stream.ts:1209` |
| `document_created`, `document_edited_by_whirl` | `inference/stream.ts:1334` |
| `html_edited_by_whirl`, `full_html_requested`, `inline_html_created` | `inference/stream.ts:1599` |
| `image_generated` | `inference/stream.ts:1928`, `imageWorker.ts:60` |
| `mcp_tools_listed` | `inference/stream.ts:2207` |
| `web_fetch` | `inference/stream.ts:2805` |
| `empty_model_response` | `inference/stream.ts:3589` |
| `memory_saved` | `inference/finalize.ts:332` |
| `memory_index_completed` | `memoryIndex.ts:407` |
| `usage_charge_sweep` | `usageLedger.ts:407` |
| `resend_contact_synced` | `clerk.ts:225` |
| `$ai_generation` | `inference/finalize.ts:173`, `inference/stream.ts:1986` and `2462`, `inference/titles.ts:163`, `suggestions/generate.ts:273`, `storeCategorize.ts:197` |
| `backend_performance` (PostHog and Axiom) | `inference/finalize.ts:230`, `inference/stream.ts:1817`, `1953`, `2004`, `2488`, `3656` and `3680` |

`$ai_generation` carries the prompt and the reply text. `POSTHOG_LLM_PRIVACY_MODE=true` drops both and keeps tokens, cost and latency (`posthog.ts:165-192`).

To list the call sites again:

```sh
rg -n "captureServerEvent\(|captureAiGeneration\(|captureAxiomEvent\(|captureBackendPerformance\(|funnel\.reachMilestone" packages/backend/convex -g '!*.test.ts' -g '!_generated'
```

### Browser events (PostHog)

`apps/v2/lib/posthog.ts` defines 35 event names and every one has at least one call site (checked). Whether each screen can be reached with billing off is not checked.

| Area | Events | Where |
|---|---|---|
| Messages | `message_sent`, `message_send_failed`, `message_edited`, `generation_retried`, `generation_stopped`, `thread_branched`, `thread_rolled_back` | `apps/v2/lib/messages.ts` |
| Queue and quote | `message_queued`, `message_dequeued`, `message_quoted` | `apps/v2/lib/message-queue.ts`, `apps/v2/components/quote-selection.tsx` |
| Threads | `thread_renamed`, `thread_title_regenerated`, `thread_deleted`, `thread_pin_toggled`, `thread_folder_changed`, `thread_shared`, `thread_share_revoked` | `apps/v2/lib/threads.ts` |
| Folders | `folder_created`, `folder_renamed`, `folder_deleted` | `apps/v2/lib/folders.ts` |
| Locked chats | `thread_locked`, `thread_unlocked`, `thread_unlock_failed`, `thread_lock_password_changed`, `thread_lock_removed`, `locked_turn_sent`, `locked_turn_failed` | `apps/v2/lib/locked/`, `apps/v2/components/locked/unlock-modal.tsx` |
| Integrations | `integration_suggestion_shown`, `integration_suggestion_clicked` | `apps/v2/components/integrations/integration-suggestion-card.tsx` |
| Sign-up and plans | `visitor_landed`, `signup_started`, `signup_completed`, `paywall_viewed`, `checkout_started` | `apps/v2/lib/funnel.ts`, `apps/v2/components/auth/sign-up-panel.tsx` |
| Speed | `frontend_performance` (PostHog and Axiom) | `apps/v2/lib/performance.ts` |

Session replay is off and exceptions are captured (`apps/v2/lib/posthog.ts:64-74`). `apps/v2/lib/telemetry.ts` removes invitation tokens and URL fragments before anything is sent. Signed-in people are identified by Clerk id with their email and name (`apps/v2/components/posthog-identity.tsx:15-18`).

### Traces (Braintrust)

Each chat turn opens a `chat_message` span whose id is the assistant message id (`inference/stream.ts:2511-2514`). `logBraintrustFeedback` already exists for ratings and has no callers (`braintrust.ts:305`).

## Gaps

1. **The core product is not measured.** The FES Directory tools and the manufacturer locator only save a result on the message (`inference/stream.ts:965-1014`). No event records which tool ran, whether it worked, how long it took or whether it found nothing.
2. **FES screens send no events.** There is no `captureEvent` call under `thread/fes`, `requests`, `orders`, `team`, `settings` or `connect` in `apps/v2/components`. Opening a profile, calling a company and sending a request are all invisible.
3. **FES backend modules send no events.** There is no capture call in `fes`, `serviceRequests`, `procurement`, `membership`, `sharing`, `uploads`, `connectors`, `modelKeys` or `freeTier`. The free-use cap is the exception, because `inference/stream.ts:711` reports it.
4. **The cause of a failed lookup is lost.** `FesDirectoryError` has a code such as `timeout` or `rate_limited`, but only its message text is saved (`fes/tools.ts:243-249`). The timeout and HTTP error branches do not log either (`fes/client.ts:245-282`).
5. **Failed turns have no reason.** The failure event carries an error flag and no error kind (`inference/stream.ts:2454-2503`).
6. **Google sign-ups go uncounted in the invite-only beta.** The webhook returns before the server event unless access mode is `public` (`clerk.ts:191`). The browser sends `signup_completed` for email sign-ups only (`sign-up-panel.tsx:70`).
7. **Stopped turns are counted twice** as `$ai_generation` (reported).
8. **There is no privacy policy or terms link** (`apps/v2/lib/site.ts:39-40`). There is no analytics consent screen either (reported).

Some questions need no new event, because Convex already stores the answer: `serviceRequests.statusHistory`, `accessRequests.status` and `decidedAt`, and `invites.acceptedAt`, `revokedAt` and `expiresAt`.

## Facts the design has to respect

- The reply action row is `MessageActions` in `apps/v2/components/thread/assistant-message.tsx:501-555`, built from `MessageActionButton`. It does not render on a failed reply, which shows `ErrorBanner` instead.
- A retry reuses the message row, clears it and gives it a new `streamId` (`messages.ts:1036-1050`). A rating stored against the message id alone would move to a different answer, so it needs the `streamId` too.
- Sending a rating to PostHog or Braintrust is network work, so it belongs in a scheduled action. `funnel.ts:115-140` shows the pattern.
- `listWorkspacesPage` in `membership/admin.ts` is a paginated list for platform admins only. An operator inbox can copy it.
- A new public function must use the guarded builders in `membership/guard.ts` or be listed in `membership/publicAllowlist.ts`.

## Outside evidence

All pages were read on Dec 26, 2026 (Pacific).

| Finding | Source |
|---|---|
| In logs from 372 developers using a coding chat, thumbs ratings covered 0.6% of interactions. The wording of follow-up prompts gave a signal on about 8%. | [Google study](https://arxiv.org/html/2509.18361v1) |
| "a similar query issued within a time interval that is short enough (such as five minutes) implies dissatisfaction" | [Microsoft Research](https://www.microsoft.com/en-us/research/publication/beyond-clicks-query-reformulation-as-a-predictor-of-search-satisfaction/) |
| "it is a mistake to uniformly consider query abandonment as a negative signal" | [Google Research](https://research.google/pubs/good-abandonment-in-mobile-and-pc-internet-search/) |
| PostHog's free plan includes 1M events a month. "Usage stops at the free tier limits, so you can't be charged by surprise." | [PostHog pricing](https://posthog.com/pricing) |
| PostHog Surveys includes 1,500 free responses a month. | [Surveys pricing](https://posthog.com/surveys/pricing) |
| PostHog can attach survey answers to an AI trace through `$ai_trace_id`, with a React hook for thumbs. | [PostHog docs](https://posthog.com/docs/ai-observability/collect-user-feedback) |
| Braintrust Starter costs $0 with 1 GB of processed data, 10k scores and 14-day retention. | [Braintrust pricing](https://www.braintrust.dev/pricing) |

Two readings of this evidence, both assumptions: a beta with tens of users will produce few ratings, so repeat questions and retries matter more. Feedback should live in our own table, because 14-day retention is too short to be the record.

## Not done

- Trigger, properties and privacy for each event, and what the PostHog `defaults: "2026-05-30"` setting captures by itself.
- Coverage of orders, connectors, model keys, sharing and uploads beyond "no event exists".
- The in-app feedback design, the first build slice with paths and tests, and the pick.
- Review by a second model.
