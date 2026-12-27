# Convex schema and query review

Reviewed on December 27, 2026: every query, index and function in `packages/backend/convex`. The code was read at `dda86a1`, and the findings marked "ran" were reproduced at `2f73ae0` or on a local Convex backend. A second reviewer reproduced them too. The rules are `packages/backend/convex/_generated/ai/guidelines.md` and the limits page that ships with Convex 1.52.0.

**Short answer.** Queries use indexes, no query scans a whole table without a cap, and every function checks its arguments. The weak spot is size. 29 reads load everything in one chat, so a very long chat stops working. Several lists stop at 50 to 200 rows and don't say so.

How to read the findings:

- **Ran** means reproduced, by a test or on a real local Convex backend. **Read** means found by reading the code only.
- **High** means someone loses work or can't go on. **Medium** means something is missing or wrong on screen. **Low** means it's rare or only costs money.
- Names like `jobs-retries` are the work streams that hold the file. "This review" means the fix comes from here.
- A pull request number means the fix is written there. It may not have shipped yet.
- Fixes that change what a query returns (11, 20, 23 and 28) need a new function beside the old one. Tabs opened before a release still call the old one.

Nobody here can see production data, so how many people hit a limit today isn't known.

## The five rules

| Rule | Result |
|---|---|
| An index for every query path | 259 of 289 queries use one. The other 30 read one-row settings tables (14), short lists (9), or are maintenance jobs run by hand (7). |
| No full scans | None without a cap. There are no `.filter()` calls on queries. |
| Pagination everywhere | Not yet. 11 queries paginate and 50 use `.collect()`. 29 of those 50 grow with one chat. The rest are mostly held down by a cap on writing, such as 25 connectors per person. |
| Validators on every function | Yes for arguments, on all 481 queries, mutations and actions. 39 of them also check what they return, which the guidelines don't require. `v.any()` appears in 5 places: `validators.ts:192`, `validators.ts:420`, `fes/phases.ts:16`, `funnel.ts:91` and `funnel.ts:134`. |
| Internal versus public | 234 internal and 247 public. 21 public functions had no caller in this repository (listed under Functions). |

## Fix these first

| | What the person sees | When | Status |
|---|---|---|---|
| 1 | Retry or Edit wipes an old reply, then fails | Any reply from before the chat's last summary | Ran. fes-ai#102 |
| 2 | Every new message fails, and so does the summary that would shorten the chat | About 16.8 MB of messages since the last summary, so mostly chats full of files | Ran. This review |
| 3 | The assistant can't see the newest document in the chat | More than 48,000 characters of documents | Ran. fes-ai#92 |
| 4 | A long chat can't be deleted, and one long incognito chat keeps the others | About 8.4 MB, or a few thousand short messages | Ran. fes-ai#58 |
| 5 | The assistant has the wrong date and time | Everyone outside UTC | Ran. Merged in fes-ai#43 |
| 6 | Two replies write into the same place | Editing a message while its reply is still being written | Ran. Partly in fes-ai#103 |
| 7 | A chat full of files is never summarized, and a summary forgets the files | 5 files of 200,000 characters | Ran. `jobs-retries` holds the file |
| 8 | Opening a second tab deletes the incognito chat open in the first | Any incognito chat | Ran. fes-ai#120 |
| 9 | A new store listing never shows up | From the 201st approved listing | Ran. `integrations` holds the store |
| 10 | "Needs approval" misses a waiting order | 25 newer orders above it | Ran. fes-ai#116 |

## Size limits, measured

Convex lets one query or mutation read 16 MiB and 4,096 index ranges. Changing or deleting a row counts as reading it again. These numbers come from the app's own functions on a real local Convex backend, with replies of 55 KB each.

| Action | Worked at | Failed at | Roughly |
|---|---|---|---|
| Lock a chat | 100 replies | 110 replies | 5.6 MB |
| Delete a chat | 145 replies | 155 replies | 8.4 MB |
| Clear incognito chats | not measured | 155 replies in one chat | 8.4 MB |
| Send, summarize, retitle, branch, roll back, open a share page, copy a shared chat | not measured | 310 replies | 16.8 MB |
| Delete a chat with short replies | not measured | 3,000 questions | 4,096 reads |

For sending and summarizing, the size counts from the chat's last summary. The other actions read the whole chat.

One attached manual can add 200,000 characters to a message, and one message can be 1 MB, so files get a chat there much sooner than typing does. Opening a heavy chat is fine: Convex returns a shorter page and the browser asks for the rest.

## Findings by module

### Turns, retries and summaries

**1. Retry or Edit loses a reply from before the summary** (high, ran, fes-ai#102)
- Query: `inference.ts` `getRequestForStream` reads messages after the summary point and before the reply.
- Problem: for a reply at or before that point the range is empty. `messages.ts` `resetAssistantMessage` has already cleared the old text by then.
- Evidence: after one retry the old text was gone and no history was sent to the model.
- Fix: read from the previous summary point, and clear the old reply only once the new run can start.

**2. A very long chat stops accepting messages** (high, ran, this review)
- Query: the same function ends in `.collect()`, and also loads up to 50 documents and 50 pages in full.
- Problem: past 16 MiB since the last summary, every turn fails. An ordinary long chat is summarized well before that, but files don't start a summary (finding 5). `compaction.ts` reads the same range, so the summary that would shorten the chat fails too. The only way on is a new chat.
- Evidence: failed at 310 replies of 55 KB, and at 17 messages of 1 MB.
- Fix: read history in pages with a byte budget, and stop reading documents once the prompt's budget is full. If the summary's read is capped too, the summary has to end at the last message it read. Today it ends at the newest message in the chat, so anything it skipped would never reach the model again. fes-ai#102 changes that line.

**3. The newest document is left out** (high, ran, fes-ai#92)
- Query: `documents` and `htmlArtifacts` by `by_thread`, oldest first, `take(50)`, in the same function.
- Problem: `prompts.ts` fills its budget in the order it's given and expects newest first. It gets oldest first.
- Evidence: with three documents of 30,000 characters, the oldest was sent whole, the second was cut at 18,000, and the newest wasn't mentioned at all.
- Fix: `.order("desc")` on both reads, then sort by last change. The index already supports it.

**4. Editing a message while its reply is being written starts a second reply** (high, ran, partly in fes-ai#103)
- Query: `messages.ts` `prepareAssistantRetryFromUser` changes the reply's row and schedules another run without checking its status. `resetAssistantMessage` does check.
- Problem: both runs write to the same row, and both are billed.
- Evidence: the call returned a new stream for the same reply and scheduled a second run.
- Fix: stop the running turn first, and ignore writes from a stream that was replaced. fes-ai#103 does the second part, so an edit still starts a second paid run.

**5. Files don't count towards the summary, and the summary forgets them** (high, ran, `jobs-retries` holds it)
- Query: `compaction.ts` `estimateThreadTokens` and `getCompactionPayload` use only the typed text.
- Problem: file text goes to the model on every turn, but a chat full of files never triggers a summary. When one does run, files from before it are no longer sent.
- Evidence: 1,000,000 characters of file text scheduled no summary. The same amount typed did.
- Fix: use the count saved on the newest reply, which already covers the whole conversation. Adding up every reply's count would start summaries far too early. Name the files in the summary, with some of their text.

**6. A summary can skip the reply being written** (medium, ran, fes-ai#102)
- Query: `getCompactionPayload` takes the newest message as the summary point, whatever its state.
- Problem: if that reply is still empty, the summary misses it and later turns never read it.
- Evidence: with a reply running, the summary point was the running reply.
- Fix: stop at the last finished reply.

**7. A summary that dies blocks its chat** (high, ran in part, merged in fes-ai#44)
- Query: `compaction.ts` sets `compactionStatus` to "compacting", and only the job itself clears it.
- Problem: the composer won't send in that state.
- Evidence: a chat marked as compacting a day earlier was still refused a new summary.
- Fix: treat an old mark as finished, and give the model call a time limit.

**8. The stuck-reply sweep can end a healthy retry** (medium, ran, fes-ai#103)
- Query: `streamWatchdog.ts` `sweepStuckAssistantTurns` goes by `heartbeatAt`.
- Problem: Retry and Edit keep the old heartbeat, so a retried reply looks dead until its first write.
- Evidence: a sweep right after a retry marked it as interrupted.
- Fix: set `heartbeatAt` when the retry starts.

**9. The Usage page fails for heavy users** (medium, ran, no owner yet)
- Query: `messages.ts` `recentUsage` reads whole replies to show a few numbers. It stops at 200 with a recorded cost, or 400 in all.
- Evidence: failed with 200 replies of 85 KB that had a cost, which is the normal case, and with 400 of 42 KB that had none.
- Fix: a small usage row per reply, filled in for old replies so the page keeps its history, or a cap on bytes read.

### Chats and sharing

**10. A long chat can't be deleted, and a long incognito chat blocks the rest** (high, ran, fes-ai#58)
- Query: `threads.ts` `deleteThread` and `purgeIncognito` loaded the whole chat and deleted it in one mutation.
- Evidence: four large chats failed on the old code, and fes-ai#58 removed all four.

**11. A shared chat stops opening for visitors** (high, ran, this review)
- Query: `threads.ts` `getSharedThread` loads every message, document and page. It runs again each time the owner's chat changes.
- Evidence: failed at 310 replies of 55 KB.
- Fix: a small header query, paged messages, and each document loaded when it's opened.

**12. Branch, roll back and copy fail on a long chat** (medium, ran, this review; `chat-sharing` holds the copy)
- Query: `branchThread`, `rollbackToMessage` and `forkSharedThread` all load the whole chat, even to undo one turn.
- Fix: read only up to the branch point, or only from the rollback point. Large copies move to a background job, and the new chat refuses messages until its copy is done.

**13. Locking a long chat fails** (medium, ran, this review)
- Query: `lockedThreads.ts` `lockThread` reads the chat twice, and changing each row counts a third time.
- Evidence: failed at 110 replies of 55 KB. The chat is left as it was.
- Fix: lock in batches, in an order that can't lose anything. Save the lock first with a "locking" mark, keep the plain text until every message has its encrypted copy, and let the person resume. Call the chat locked only at the end. If the batches went first and the tab closed, those messages would be encrypted with a key nobody saved.

**14. A second tab deletes the incognito chat in use, and an abandoned one stays** (high, ran, second tab in fes-ai#120)
- Query: every app load calls `purgeIncognito` without a chat id, which clears all of the person's incognito chats.
- Problem: that includes one open in another tab. If the person never comes back, nothing clears it.
- Fix: on load, skip chats that are open in another tab, as fes-ai#120 does. An hourly job for abandoned chats is still to do. It can't go by idle time alone, or it would delete a chat left open over lunch, and the server can't see the browser lock fes-ai#120 uses. The open tab has to check in.

**15. React visuals stop working in a branch or a copy** (medium, ran, fes-ai#104 for a branch, fes-ai#112 for a copy)
- Query: `branchThread` and `forkSharedThread` don't copy `runtime`.
- Evidence: the original kept "react". Both copies had none, so they're treated as plain HTML.
- Fix: copy `runtime`.

**16. Files from a retried reply stay in the chat** (medium, ran, waiting for David)
- Query: `resetAssistantMessage` clears the reply but not the documents its first try wrote.
- Evidence: the Files list still showed the first try's document. The assistant is given both versions.
- Fix: once the new reply finishes, delete only the first try's documents that nobody changed. Deleting them when the retry starts could lose a document the person had edited or shared, and leave nothing if the retry failed. Removing stored files on delete, rollback or retry is on hold until David decides.

**17. An edit to a document can be lost** (medium, read, no owner yet)
- Where: `artifact-panel.tsx`. A failed save is ignored, and closing the panel right after typing cancels the save.
- Fix: save on close, and say so when a save fails.

### Search

**18. One long chat pushes the others out of search** (medium, ran, this review)
- Query: `historySearch.ts` `deepSearch` takes the 32 best messages, then groups them by chat. `searchMessages`, the assistant's own search, takes the 10 best and doesn't group.
- Evidence: 40 matches in one chat hid the match in another. In the assistant's search, 12 were enough.
- Fix: keep reading until enough chats are found, with a stop on rows and bytes.

**19. The assistant's own search may fail on long questions** (medium, read, this review)
- Query: `searchMessages` passes the question through as typed. The other two searches cut it to Convex's 16 terms.
- Fix: use the same `clampSearchTerms`.

### Store, connectors and skills

**20. Store lists stop at the 200 oldest approved listings** (medium, ran, `integrations` holds the store)
- Query: `integrationStore.ts` `listStore` and `searchForSuggestion`, `skillStore.ts` `listStore`, `composio.ts` `addedComposioRows`: `take(200)`, then filtered in code.
- Evidence: with 201 approved listings, the newest one was missing from both stores.
- Fix: an index on status, enabled and name, then pages.

**21. An admin's Composio extensions use up their own limit of 50** (medium, ran, `integrations`)
- Query: `integrations.ts` `listMine` and `create` count every row the admin added.
- Evidence: with 51 extensions the oldest was missing, and registering another was refused.
- Fix: count only hand-registered rows.

**22. An agent that names many long skills fails on every message** (medium, ran, no owner yet)
- Query: `customSkills.ts` `findRuntimeCustomSkill` reads all of the person's skills again for each skill the agent names.
- Evidence: failed with 8 named skills out of 20 at the 100,000 character cap. Two named skills worked.
- Fix: read them once.

**23. The console loads every pending request in full on every page** (medium, ran, `authz-review` and `integrations` hold the functions)
- Query: `listPendingRequests` in `skills.ts` and `integrations.ts` return whole rows, and the console shell loads both to show one number.
- Evidence: the query failed once there were enough full-size requests.
- Fix: a count for the shell, and pages for the list or a separate table for the long text. Returning shorter rows doesn't help, because Convex still reads each row whole.

**24. The shelf job reads every approved listing and stops at 500** (low, read, no owner yet)
- Query: `storeCategorize.ts` `listUncategorized`.
- Fix: an index on status and category.

**25. One failing toolkit makes every Connectors visit sync all 12** (low, read, `integrations`)
- Query: `connectors/sync.ts` `oldestSync` returns 0 if any toolkit has never synced.
- Fix: remember when a sync was last tried.

### Team, orders and admin

**26. A changed email never reaches the team page** (medium, ran, `workspaces` and `clerk-sessions` hold the files)
- Query: `memberships.email` and `name` are written once. `recordClerkUser` updates only `clerkUsers`.
- Problem: if the old address goes to a new person, they can't join.
- Evidence: after a change in Clerk, the team page still showed the old address and name. It has since started showing the new address, but the name stays old.
- Fix: update the active seat when Clerk reports a change. fes-ai#127 lets the new person in.

**27. A second platform admin can be locked out of saving** (medium, ran, fes-ai#127)
- Query: `membership/guard.ts` `activateSeat` treats a missing email as an address two people share.
- Evidence: the first admin's save worked, and the second got "Another account with this email already has a seat".
- Fix: skip that check when there's no email.

**28. Lists that stop without saying so**

| List | Query | What goes missing | Status |
|---|---|---|---|
| Access requests | `membership/access.ts` `listRequests`, newest 200 | The people who have waited longest | Ran. `workspaces` |
| Open invites | `membership/invites.ts` `list`, newest 200 of any status | The oldest open invites, which then can't be revoked on screen | Ran. Merged in fes-ai#87 |
| Orders, "Needs approval" | `procurement.ts` `listOrders`, filtered in the browser over loaded pages | Waiting orders further down | Ran. fes-ai#116 |
| Models | `models.ts` `listEnabled` and `listAll`, oldest 100 | The model just added | Ran. No owner yet |
| Platinum requests | `platinum.ts` `listInterest`, newest 100 | Older requests | Read. No owner yet |

Fix for each: paginate, or show that the list was cut.

**29. Resetting everyone's usage fails at the last step** (low, read, no owner yet)
- Query: `admin.ts` `recordResetNotices` does one read per customer in a single mutation.
- Problem: past 4,096 customers the quotas are reset but no notice is saved, and the admin sees an error.
- Fix: save the notices in batches of 200.

### Switched off in production today

Memory and billing are off, so nobody hits these yet. They should be fixed before either is turned on.

- **Memory sync covers only the newest 300 chats** (medium, read). `memoryIndex.ts` `collectThreadIdsSince` then moves its starting point past the older ones for good. A failed upload is skipped the same way. fes-ai#45 fixes two other memory problems, not these.
- **Supermemory's old API shuts down on December 31, 2026.** Eleven calls still use it, ten once fes-ai#45 merges. Memory can't be turned on after that until they move to v5.
- **A retried charge can take more than the reply cost** (medium, read, `metering` holds the file). `inference/billing.ts` `deductUsageWithOverflow` splits the charge again on each try. Save the split before the first try.
- **Charges are given up after about 4 h 40 min of failures** (low, read, `metering`), and nothing shows it.

### Cost only

- `compaction.ts` `maybeScheduleCompaction` reads the whole chat after every reply just to count characters. The count is already saved on the reply.
- `membership/guard.ts` `resolveIdentity` reads the person's Clerk row on every call for an email label only one screen shows.
- `messages.ts` `listPage` runs again on every small write to a running reply, including a heartbeat every 25 seconds.
- `skillStore.ts` and `customSkills.ts` read each skill's full text to list its name. With enough full-size skills the store and the shelf job fail too, so this one is more than cost.

## Indexes

**To add.** These go to `workspace-shapes` as one request. The one on `threads` can be large, so it goes in staged.

| Table | Fields | For finding |
|---|---|---|
| `integrations`, `skills` | status, enabled, name | 20 |
| `integrations`, `skills` | status, category | 24 |
| `integrations` | userId, composio.slug | 21 |
| `purchaseOrders` | workspaceId, status | 28 |
| `threads` (staged) | incognito, and when the open tab last checked in | 14 |

**To drop later.** Nothing reads the first nine below, in the code or in the tests. Dropping an index isn't additive, so it waits for a release that won't be rolled back.

- `messages.by_user_created_at`, the largest, with one entry per message
- `documents.by_user`, `htmlArtifacts.by_user`, `skillInstalls.by_skill`, `serviceRequests.by_creator`
- `agentApprovals.by_thread_hash_status` and `by_user`, `slotPrizes.by_owner`, `accessRequests.by_email`
- `threads.by_folder`, once `folders.ts:109` uses `by_folder_updated_at`

Keep `memberships.by_user` (tests read it, and fes-ai#81 will), `invites.by_email` (fes-ai#135 reads it), `usageCharges.by_assistant_id` (planned for refunds) and the unused ones on `teams`, `teamMembers` and `adminReadAudit`, whose features aren't on yet.

## Functions

At `2f73ae0`, these public functions had no caller in this repository:

- `agents:getAgent`, `folders:reorderFolders`, `threads:setModel`, `lockedThreads:beatLockedTurn`
- `homeSuggestions:get`, `dismiss` and `replenish` (`authz-review` is removing them)
- `memory:listMemories`, `getMemoriesByIds`, `updateMemory`, `deleteMemory` and `clearMemories`
- `userContext:report`, which the app has called since fes-ai#43
- `slotRewards:reconcile`, which an admin runs by hand
- Kept for older open tabs: `modulePreferences:save`, `membership/admin:listWorkspaces`, `messages:listForThread`, `threads:listForCurrentUser`, and `serviceRequests/requests:create`, `list` and `cancel`

fes-ai#85 has since left eight more without one: `platinum:myInterest` and `expressInterest`, `slotActions:play` and `activate`, `slotCodes:guestPrizes` and `redeem`, `slots:shop` and `account`.

"No caller" comes from a text search of the apps and packages here. An older open tab could still call one.

## Checked and fine

- **Order and request history** can't outgrow its row: at most 5 steps for an order and 101 for a request.
- **Order and request logs** page to the end in the right order.
- **Connector reads** are capped at 25 rows per person, and no screen gets a saved token back.
- **Shared counters**, such as the free plan's daily total, are far below the write rate where Convex would start retrying.
- **Webhooks and cron jobs** finish at any size seen here. Four cleanup jobs stop after one batch, which only matters above several thousand rows a day.

## Not checked

- Production data sizes, and each model's own context limit. A chat full of files may hit the model's limit before Convex's.
- The live site, because most of this needs a signed-in seat.
- Whether the maintenance jobs in `artifactBackfill.ts` and `connectors/migrate.ts` have been run in production.
