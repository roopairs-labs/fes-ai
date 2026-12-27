# Error handling audit (partial)

Goal: every error a person can meet in FES AI says what happened and what to do next, front and back.

**Status, 27 December 2026: partial.** A Claude usage limit cut the audit off. The base is `e0aac3d`. Sixteen area readers were started and none finished, so no area below counts as audited. The findings here are only the ones confirmed by a run or by reading the exact lines. Nothing was checked in a browser, and nothing has been fixed.

Severity: S1 loses work or misleads on a core flow. S2 shows technical text, fails silently, or gives a false answer elsewhere. S3 is vague or missing a next step.

## Findings so far

### 1. [S1] A failed locked-chat reply is saved as finished

- Path: `apps/v2/lib/locked/stream.ts:314` and `:329`, `apps/v2/lib/locked/use-locked-thread.ts:430-438`
- Today: the reader never checks the response status, and it treats a stream that closes early as a clean finish. A 500 or 502 whose body is not one of our event lines returns empty text and no error. A stream that closes with no `done` line returns the cut-off text and no error. Both get the status `complete`.
- Reproduce: call `runLockedTurn` with a stubbed `fetch` that returns (a) a 500 with a JSON body, (b) a 502 HTML page, (c) one `delta` line and then the end of the stream.
- Fix: treat a non-2xx response as a failure, and treat an end of stream without `done`, `error` or `settled` as cut off. Copy with no text: "FES AI couldn't finish this reply. Try again." Copy with some text: "The connection dropped before this reply finished. Try again."
- Test: extend `apps/v2/lib/locked/stream.test.ts` with the three cases.
- Evidence: ran it. How an empty finished reply looks on screen was not checked.

### 2. [S2] Locked chats store the browser's own error words

- Path: `apps/v2/lib/locked/stream.ts:388-391`, `apps/v2/lib/locked/use-locked-thread.ts:423-426`
- Today: with no connection the reply's error is "Failed to fetch". A connection that drops midway gives "network error".
- Reproduce: `runLockedTurn` with a `fetch` that rejects with a `TypeError`, or a body that errors after one line.
- Fix: map browser network errors to "FES AI couldn't connect. Check your internet connection, then try again." Keep messages the server wrote.
- Evidence: ran it. Where the text renders was not traced.

### 3. [S2] The shared `errorText` helper shows browser errors and drops access messages

- Path: `apps/v2/lib/integrations-data.ts:247-262`, used at 41 call sites (integrations, connectors, skills, memory, model keys, agents, approvals)
- Today: any client-side `Error` is printed as is, for example "Failed to fetch" or "Failed to set the 'href' property on 'Location'...". A server refusal shaped `{ code, message }`, which is how access errors arrive, is dropped, so the person reads "Couldn't install that. Try again." when trying again cannot help.
- Reproduce: call `errorText` with a `TypeError`, a `DOMException`, and a `ConvexError` whose data is `{ code: "NOT_A_MEMBER", message: "..." }`.
- Fix: read `data.message` when the data is an object, as `components/orders/order-errors.ts` already does, and use the caller's fallback for browser errors.
- Test: a new unit test beside the helper with those three shapes.
- Evidence: ran it.

### 4. [S2] The manufacturer locator can report "No matches" when a source broke

- Path: `packages/backend/convex/fes/locator.ts:267-280` and `:312` (owner: tool-calls)
- Today: if a locator renames its coordinate fields, its rows are dropped, the source counts as "ok, 0 found", the model is told "No matches." and that answer is cached. If the brand's locator is down and CFESA has nothing nearby, the summary still leads with "No matches." and only mentions the outage further down.
- Fix: when every row is unreadable, report the source as an error and do not cache it. When a brand source failed, lead with that: "True's service locator didn't answer, so this list may be incomplete."
- Evidence: ran it with fixture responses. No live site was called.

### 5. [S2] Dismissing a connector notice can fail silently

- Path: `apps/v2/components/settings/connectors/connector-list.tsx:88`
- Today: `void actions.dismissRevocation(cleanupId)` has no catch, so a failure shows nothing and the notice stays.
- Fix: show a toast, "Couldn't dismiss that notice. Try again.", the way the disconnect action in the same file does.
- Evidence: read the code.

### 6. [S3] Server sentences written for people are hidden in production

- Path: `packages/backend/convex/integrationStore.ts:329,369,379,446` (owner: integrations), `skillStore.ts:156,173,178`, `mcpServers.ts:96,106,132,142,402`, `customSkills.ts:21,32`
- Today: these are thrown as plain `Error`. Convex hides plain error text from the browser in production, so "You already have this integration installed." becomes "Couldn't install that. Try again."
- Fix: throw `ConvexError` with the same sentence. The backend has 203 plain `Error` throws and 218 `ConvexError` throws outside tests. Many of the plain ones are internal checks and should stay. Sorting them is still to do.
- Evidence: ran `errorText` on errors shaped the way the Convex client builds them. Not observed on a production deployment.

### 7. [S3] A ZIP that does not exist reads as an outage

- Path: `packages/backend/convex/fes/locator.ts:383-384` and `:412` (owner: tool-calls), `packages/connectors/src/core/geocode.ts:23-24` (owner: locator)
- Today: the ZIP service answers 404, and the card says "The location lookup could not be reached. Try again shortly." The clearer "ZIP 00000 could not be located." never runs.
- Fix: treat that 404 as not found: "We couldn't find ZIP 00000. Check the number, or give a city and state."
- Evidence: ran it with fixture responses.

### 8. [S3] Locator cards can show internal field names

- Path: `packages/backend/convex/fes/locator.ts:347` and `:354` (owner: tool-calls)
- Today: a bad argument from the model puts "radiusMiles must be a number." or "The zip is too long." on the card.
- Fix: keep the precise text for the model and show the person "That search didn't work. Try again with a ZIP code or a city and state."
- Evidence: ran it.

### 9. [S3] One generic toast covers most chat and folder actions

- Path: `apps/v2/lib/toasts.ts:60`, with 17 calls in `chat-view.tsx`, `thread-row.tsx`, `thread-list.tsx`, `folder-section.tsx` and `thread/thread-share.tsx`
- Today: rename, move, retry, branch, roll back, compact and unshare all fail with "Something went wrong. Try again?", and the server's reason is thrown away.
- Fix: let `runMutation` take a fallback for the action, such as "Couldn't rename that chat. Try again.", and prefer the server's own words when it sent some.
- Evidence: read the code.

## What was run

- The CI typecheck and test steps at `e0aac3d` passed on this machine with Bun 1.4.4 (CI pins 1.4.5). This branch adds only this file.
- Three throwaway probes covering findings 1, 2, 3, 4, 6, 7 and 8. They assert today's behaviour, so they need rewriting as regression tests.
- A script that follows each Convex call in `apps/v2` to its error handler. The version that finished saw 127 calls and flagged 5 as unhandled: finding 5, plus 4 false alarms. It left 45 more for a person to look at. A corrected version was cut off before it printed anything, so treat this list as incomplete.

## Handoff

- Done: nine confirmed findings, the audit method, and a passing baseline.
- Not done: all sixteen area audits, any browser check, any fix, any regression test.
- Next step: fix findings 1 to 3 with tests, since they are confirmed and no other thread had claimed those files at the last check. Then run the area audits, two readers at a time.
