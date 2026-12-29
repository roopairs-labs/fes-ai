# Workspaces, chat sharing and onboarding: design

Status: design plus slice 1 on `fes/workspace-sharing` (base `origin/main` 5390e3a). Written Dec 24, 2026 (PST).
Scope owner: this branch owns chat audience, the sharing backend and UI, guest invites and audited admin reads.
Not owned here: chat-first onboarding, module entitlements (`workspaceModules`), personal navigation and module preferences (`modulePreferences`, mobile). The purchasing chat builds those (onboarding landed on main in bb2ed6c); this doc only points to them.

Sources: David's decisions in the session copy of `convex-standard.md` ("Modules (planned)" to the end), `docs/fes/convex-standard.md` (R1 to R10), `docs/fes/beta-core-sources.md`, the code at 5390e3a, and Claude's [share a chat with specific people](https://support.claude.com/en/articles/16762496-share-a-chat-with-specific-people).

Legend: **[decided]** David confirmed it. **[OPEN]** not decided; nothing here builds it as a default. **[proposal]** this doc's suggestion, needs David.

## 1. Decisions this design follows

- [decided] Business-first workspaces; an independent can have a personal workspace. The creator is owner/admin; invitees join as Member unless an admin picks Admin.
- [decided] Admins create teams, invite people and decide module access. Personal sidebar preferences never authorize anything.
- [decided] Chats are Private by default, labeled "You and workspace admins". Audiences: Private, Shared with selected people, Team, Workspace.
- [decided] Workspace admins can read private chats in their own workspace through an audited, read-only path that is separate from taking part. No silent cross-workspace access, platform admin included.
- [decided] Chats from before someone joined a workspace stay personal unless the person moves them.
- [decided] External guests: one person, one chat, by email (email first, optional recipient-bound link), verified through Clerk, no seat. They see that chat only and may then create an account and request beta access.
- [decided] Sharing shares the full history, after a clear disclosure.
- [decided] Every feature works by chat, by screen, or both; chat tools and screens call the same internal functions.

Open decisions that block later slices are collected in section 10.

## 2. What exists today (5390e3a)

- `threads` belong to one person (`userId`). No workspace field. Membership never exposes a chat, admins included.
- About 45 places check `thread.userId !== userId` by hand, through five copies of `getOwnedThread` (threads.ts, messages.ts, compaction.ts, lockedThreads.ts, messageQueue.ts `ownedThread`) plus inline checks.
- Share links: `threads:shareThread` mints `shareId`; `threads:getSharedThread` and `forkSharedThread` read by token. They use the guarded builders, so in invite-only mode any active member of any workspace with the link can view, including people outside the sharer's company. The UI (`apps/v2/components/thread/thread-share.tsx`) says so.
- `membership/*` has workspaces, memberships (owner/admin/member), invites (hashed token, expiry), the Clerk webhook mirror (`clerkUsers`) and the deferred re-check `isStillAllowed`.

## 3. Data model

All new thread fields are optional, so every existing row validates unchanged and reads as personal and private. Field absent means the old behavior.

### 3.1 `threads` (new optional fields)

| Field | Type | Meaning | Slice |
|---|---|---|---|
| `workspaceId` | `v.optional(v.id("workspaces"))` | Absent: personal chat (all chats from before Dec 29, 2026). Present: the workspace that governs audience and admin read. Written by the server from the maker's active seat on new ordinary chats. | 1 |
| `audience` | `v.optional("private" \| "selected" \| "team" \| "workspace")` | Absent reads as `private`. | 1 |
| `teamId` | `v.optional(v.id("teams"))` | Only when `audience === "team"`, and only a team in the same workspace counts. | 1 |

Index rule for large existing tables (threads, messages): a new index ships `staged: true` under a new name and is enabled in a later deploy; no index is deleted or replaced in the same release. Staged indexes cannot be queried, so nothing reads them until enabled.
Index added in slice 1, staged: `by_workspace_audience_updated_at` on `["workspaceId", "audience", "updatedAt"]` for the Workspace audience list (R1: paginated). The Team list will add `by_team_updated_at` ["teamId", "updatedAt"], also staged. No index is removed.

Participants are a table, not an array on the thread. Convex cannot index into an array, so "Shared with me" would need a scan of every thread. The table also keeps the sidebar's reactive thread query from re-running when someone is added.

### 3.2 `threadParticipants` (slice 4)

`threadId`, `workspaceId`, `userId` (Clerk subject), `addedBy`, `addedAt`, `removedAt?`.
Indexes: `by_thread_user` ["threadId", "userId"], `by_user_added` ["userId", "addedAt"], `by_thread` ["threadId"].
Only members of the thread's workspace can be participants. People outside go through `threadGuests`.

### 3.3 `threadGuests` (slice 6)

`threadId`, `workspaceId?` (absent for a personal chat), `email` (normalized), `tokenHash` (SHA-256 of a 32-byte random token, same helper as `membership/invites.ts`), `status` ("pending" \| "accepted" \| "revoked"), `expiresAt`, `invitedBy`, `createdAt`, `acceptedSubject?`, `acceptedAt?`, `revokedAt?`, `revokedBy?`, `emailState?` ("not_sent_flag_off" \| "queued" \| "sent" \| "failed").
Indexes: `by_token_hash`, `by_thread` ["threadId"], `by_thread_email` ["threadId", "email"], `by_subject` ["acceptedSubject"].
Expired is derived from `expiresAt` at read time, never stored. Guest reads and posts are audited (see 3.6).

### 3.4 `teams` and `teamMembers` (tables and read helpers in slice 1; admin screens in slice 5)

Owned by this branch (agreed with the purchasing chat, which does not model teams). New tables in `sharing/tables.ts`.
`teams`: `workspaceId`, `name`, `createdBy`, `createdAt`, `archivedAt?`; index `by_workspace`.
`teamMembers`: `teamId`, `workspaceId` (copied from the team), `userId`, `active`, `addedBy`, `addedAt`, `removedAt?`, `removedBy?`; indexes `by_team_user`, `by_workspace_user_active` ["workspaceId", "userId", "active"], `by_team_active` ["teamId", "active"].
One row per (team, user), ever: removing sets `active: false`; adding again reactivates that row (`addTeamMember`), so removed history cannot crowd out an active team or create a duplicate. Cap: a person can be on at most `MAX_ACTIVE_TEAMS_PER_MEMBER` (50) active teams per workspace; `addTeamMember` refuses past it with `TEAM_LIMIT`.

Contract for callers, including the module entitlement work (`sharing/teams.ts`):

```ts
teamIdsFor(ctx, { workspaceId, userId }): Promise<Id<"teams">[]>
isTeamMember(ctx, { teamId, userId }): Promise<boolean>
```

- Both work in query and mutation ctx and never write.
- Scoped to the person's active seat: if `activeMembershipFor(userId)` is not in that workspace (no seat, removed seat, seat elsewhere), the answer is `[]` / `false`.
- Only active rows: an inactive `teamMembers` row, an archived team, or a row whose `workspaceId` differs from its team's is ignored.
- Indexed and bounded on active rows only: `teamIdsFor` reads `by_workspace_user_active` (active true) with `take(50)`, the cap; `isTeamMember` reads the team plus the single `by_team_user` row. No scans.
- Writers `addTeamMember` / `removeTeamMember` (plain helpers, idempotent) check the target's active seat and the cap; the admin role check belongs to the slice 5 mutations that call them.
- Platform admins get no special case.
- Writers (create team, add, remove, archive) come in slice 5 as internal mutations behind admin role checks, shared by chat and screens.

### 3.5 `workspaceModules`, `modulePreferences`

Owned by the purchasing chat (landed on main in bb2ed6c). This design relies on one rule from them: nothing in `modulePreferences` (keyed by workspaceId and userId) is read by the thread access function.

### 3.6 `adminReadAudit` (slice 1, table only)

`workspaceId`, `threadId`, `adminUserId`, `action` ("open" \| "read"), `at`, `expiresAt` (end of the read window), `reason?`.
Indexes: `by_workspace_at`, `by_thread_at`, `by_admin_thread` ["adminUserId", "threadId", "expiresAt"].
Why a window: Convex queries cannot write. The admin opens a chat through a mutation that writes the audit row; the read-only query then requires a live row for (admin, thread). Every open is one row, so the trail shows who, which chat, when.
Guest events get a sibling table `threadGuestEvents` (guestId, threadId, action "read" \| "post", at) in slice 6.

## 4. One thread access function

File: `packages/backend/convex/sharing/threadAccess.ts` (slice 1).

```ts
type ThreadCapability = "read" | "post" | "manage";
type ThreadAccessDecision =
  | { allowed: true; via: "owner" | "participant" | "team" | "workspace" | "guest" }
  | { allowed: false; reason: "not_found" | "not_owner" | "cross_workspace" | "flag_off" | "not_granted" };
decideThreadAccess(ctx, thread, userId, capability): Promise<ThreadAccessDecision>
```

Rules, in order:
1. No thread: deny `not_found`.
2. Owner (`thread.userId === userId`): allow every capability. This is today's rule and stays first. With `FES_CHAT_OWNER_NEEDS_SEAT` exactly `on` (default off), an owner with no active seat in the chat's workspace is denied `cross_workspace` (section 10, item 1).
3. `manage` (rename, delete, share, lock, audience, rollback, model, agent) is owner only. [OPEN] whether an Owner/Participant/Viewer role model changes this.
4. Everything below runs only when `FES_THREAD_AUDIENCES` is exactly `on` (default off). Flag off: deny `flag_off`. Slice 1 ships with it off, so behavior is owner only.
5. Personal chat (no `workspaceId`) or a locked or incognito chat: deny. Locked and incognito chats are never shared.
6. The caller's active seat (`activeMembershipFor`) must be in `thread.workspaceId`, otherwise deny `cross_workspace`. No exception for platform admins.
7. Audience grants (read only): `workspace` for any active member of the chat's workspace; `team` for an active member of `thread.teamId` (via `isTeamMember`) when that team is in the chat's workspace; `selected` once slice 4 adds participants (denied `not_granted` until then). [OPEN] whether Team and Workspace audiences also grant `post`.
8. Guests (slice 6) match on `threadGuests.by_subject` plus the thread id, accepted and unexpired, and the guest's mirrored verified email still equal to the invite email. Guests never pass rule 6; they are not workspace members.

Admin read is a separate function, `adminReadThread`, never a branch of `decideThreadAccess`. It requires: the caller is admin or owner of `thread.workspaceId`; the chat has a `workspaceId` (personal chats are never admin readable); a live `adminReadAudit` row; and the hard-coded `ADMIN_READ_SHIPPED = false` constant flipped in a reviewed commit after the announcement (section 6). An env flag alone can never turn it on. It returns read-only data and never adds the admin as a participant.

Deferred work (R5): every scheduled turn, title job, approval and tool call that acts for a poster re-checks `decideThreadAccess(…, "post")` for that poster at run time, next to `isStillAllowed`.

### 4.1 Wired on this branch (owner-only result while the flag is off)

- threads.ts `getOwnedThread` [manage]: `updateThread`, `regenerateTitle`, `setPinned`, `setFolder`, `setModel`, `deleteThread`, `shareThread`, `unshareThread`, `branchThread`, `rollbackToMessage`. `getThreadArtifacts` [read], without the legacy `/visual` token for readers.
- messages.ts `listPage` and the deprecated `listForThread` [read] (reader payload, 4.4); `getOwnedThread` [post] for `sendUserMessage`, `updateUserMessage`, `prepareAssistantRetryFromUser`, `resetAssistantMessage`, `answerQuestionPhase`, `updateAssistantMessage`, `getOwnedMessage`. Post is granted to no one but the owner until the roles decision.
- messageQueue.ts `ownedThread` [manage]: owner only on purpose (4.3).
- agents.ts `setThreadAgent` [manage], `threadAgent` [read].
- `tests/threadAccessCoverage.test.ts` lists every remaining hand-written ownership decision (owner comparisons on either side, `thread.userId` aliases, by_user thread reads), tags each MIGRATE, OWNER or RESOURCE, and fails on anything new.

### 4.2 Must migrate before `FES_THREAD_AUDIENCES` can go on

Each moves to `decideThreadAccess` (or a viewer-specific variant) with an owner/reader/outsider test:
- `messages.ts` `getStreamBody`: checks `message.userId`; a reader of a live reply needs [read] on its thread.
- `inference.ts` stream HTTP (`assistant.userId`, around line 107) and the title re-check (around line 1831).
- `membership/turnAccess.ts` `threadOwnerStillAllowed` and `endTurnIfAccessLost`: re-check the poster per R5.
- `messageQueue.ts` `drainQueuedMessages`: drains as the queued row's author (always the owner, since the queue is owner only); must re-check that author's thread access at drain time, not only their seat.
- `agentApprovals.ts` (thread checks around lines 63, 174, 362, 441): an approval belongs to the poster; re-check at consume time.
- `threads.ts` `existsForCurrentUser` (from main): owner only, so a reader opening a shared chat by URL would see "Chat not found"; needs [read].
- `compaction.ts` (`getOwnedThread`, `getCompactionPayload`, `getThreadForCustomer`, `compactThread`): billing and compaction stay with the owner; decide whether a reader's view triggers nothing (proposal: yes, nothing).
- `documents.ts` `getDocument` and `html.ts` `getHtmlArtifact`: owner by `row.userId`; readers need [read] through the artifact's thread, with the same stripping as 4.4.

### 4.3 Owner only on purpose (never widened)

- Live bindings (`artifactData.ts` `artifactBindings`, `chartBinding`): they run the owner's connectors. A reader sees a locked card, as on share links.
- The message queue: queued rows are the owner's typed-ahead turns.
- Locked chats (`lockedThreads.ts`): never shared.
- Usage (`messages.ts` `recentUsage`), memory (`userMemory.ts`, `memoryIndex.ts`), chat search (`historySearch.ts`), folders (`folders.ts`), sidebar listing (`threads.ts` `listForCurrentUser`, `runningThreadIds`), `purgeIncognito`, `artifactBackfill.ts` (system).
- `serviceRequests/requests.ts` links a request to its creator's own chat; module records keep their own permission.

### 4.4 Reader payload and attachment downloads

- Anyone but the owner gets `sharing/viewer.ts` `formatMessageForViewer`: id, role, text, time, status and attachment names, sizes and types. No phases (reasoning, tools, search, artifact internals), no model, cost, token, memory or stream metadata, no mention chips, no storage URL, inline data or extracted text.
- Attachments download through `GET /sharing/attachment?messageId&attachmentId` with the Clerk bearer token. Every request re-runs the membership gate and `decideThreadAccess`, and the file streams as a download with `Cache-Control: no-store`, `nosniff` and no referrer. No reusable Convex storage URL reaches a reader. The route answers 404 while the flag is off, owner included.
- Hardening: HEAD (which Convex routes to the GET handler) answers from storage metadata without loading the file; files over 25 MB get 413 (the composer caps uploads at 20 MB); `Content-Type` comes from an allowlist and falls back to `application/octet-stream` (HTML, SVG, XML and scripts always do); `filename` is an ASCII fallback with quotes, semicolons, backslashes, CR/LF, control characters and any path stripped, and `filename*` is RFC 5987 encoded; a per-person fixed window allows 60 GET requests a minute (HEAD checks without spending), then 429 with `Retry-After` (counter table `sharingDownloadWindows`, pruned as it goes; no rate limiter component is installed).

## 5. Existing share links

[decided] Current links stay exactly as they are (`shareId`, any member in invite-only mode, anyone in public mode).
[decided] Guest invites replace the broad link for sending a chat to one outside person.
Recording a chat's company (`threads.workspaceId`) doesn't change who opens a link, and won't until David decides otherwise (section 10, item 10).
[OPEN] Public snapshot links: not decided; nothing builds them.
[proposal] Once guests ship, narrow `getSharedThread` in invite-only mode to members of the sharer's workspace, and say so in the share popover. Needs David.

How legacy links are revoked today, and the gap:
- `unshareThread` clears only the thread's `shareId`. The per-artifact tokens `shareThread` minted (`documents.shortId` for `/doc`, `htmlArtifacts.shortId` for `/visual`) stay live, and `documents:getSharedDocument` / `html:getSharedArtifact` redeem them for any member with no workspace check.
- There is no per-artifact revoke: only deleting the artifact or the chat kills its token.
- Mitigation on this branch: audience responses never include these tokens (readers get `shortId: null`).
- [proposal] Make `unshareThread` also clear the artifact tokens `shareThread` minted, and add a per-artifact "stop sharing". This changes owner behavior, so it needs David.
- Fixed here (pre-existing bug): `shareThread` checked `lock` but not `incognito`; it now refuses incognito chats. Tokens minted on incognito chats before this fix no longer redeem (`getSharedThread` returns null) or fork (`forkSharedThread` refuses).

## 6. Announcement before admin read turns on

Admin read stays disabled (`ADMIN_READ_SHIPPED = false`) until all of this ships and David says go:
1. Audience pill on every workspace chat reads "You and workspace admins" for Private. Personal chats read "Only you" because no admin can read them.
2. A one-time in-app notice to every active member of each workspace, explaining that admins can read workspace chats, that pre-join chats stay personal, and how to keep a chat personal. Acknowledgment stored per user and workspace (`adminReadNotices` table, slice 7).
3. Admin read applies only to chats created in the workspace after the notice date. In code: `adminReadMayCover` (`adminRead/coverage.ts`), which also leaves out a chat holding any message written before that date (a branch or copy of an older chat). Chats record their workspace from Dec 29, 2026, before any notice, so this rule is what keeps them unreadable. [OPEN] whether to also cover chats created after the workspace existed but before the notice; this design says no.
4. [OPEN] notice period between the announcement and the first admin read, and whether workspace admins get a matching notice about the audit trail.
5. Workspace members can see that admin reads happen (count per chat or a workspace log). [OPEN] which.

## 7. Guest invite email (flag stays off)

- Sender: existing Resend helper (`convex/email.ts`). New internal action `sharing/guestEmail.sendGuestInvite` (slice 6).
- Flag `FES_GUEST_INVITE_EMAIL` must be exactly `on`. Default off. When off, the action records `emailState: "not_sent_flag_off"` and returns without calling Resend; the sharer sees a copyable recipient-bound link instead.
- Content: sharer's mirrored name, chat title, the link, the full-history disclosure, expiry date. No message text in the email.
- The raw token appears only in the link inside the email body and the sharer's copy button; it is never logged, stored, or sent to analytics.
- Tests stub `fetch` and assert zero calls with the flag off, and that the link only accepts the invited, Clerk-verified address (from `clerkUsers`, never `identity.email`, per R9).
- [proposal] Per-sharer daily invite cap (rate limiter component, R8), like Claude's.

## 8. Chat-first onboarding

Owned by the purchasing chat (landed on main in bb2ed6c). Contract this branch provides for it:
- Sharing actions are internal mutations: `sharing/audience.setAudienceInternal`, `sharing/participants.addInternal`, `sharing/guests.inviteInternal`. The share popover and the chat tool both call these, so neither is second class.
- In chat, the model proposes an inline choice ("Share with Ana only" / "Share with the whole workspace"); the click runs the mutation. No write from model text.
- The disclosure ("everything in this chat, from the start, becomes visible") renders in both the popover and the inline chat card before the click.

## 9. Build plan

Every slice: flags default off, backend bun suite, vitest twice in parallel mode, tsc for backend and apps/v2, apps/v2 bun test, gitleaks on the range.

1. **Schema and access function (this branch).** Optional `threads.workspaceId`, `threads.audience`, index; `adminReadAudit`; `sharing/threadAccess.ts`; `teams`, `teamMembers` and `sharing/teams.ts` (teamIdsFor, isTeamMember, addTeamMember, removeTeamMember) with the Team read grant; wire threads.ts, messages.ts, messageQueue.ts and agents.ts; reader payload and `/sharing/attachment`; team rows end with the seat; `tests/threadAccessCoverage.test.ts` fails on any new hand-written ownership decision. Tests: existing threads (no new fields) behave identically for owner and stranger on every wired function; share links unchanged; decision function denies cross-workspace, personal, locked, incognito, platform admin; flag off denies everything but owner; admin read constant is false.
2. **Wire every call site in 4.2.** Each lowers its count in the coverage test. Tests: owner, reader and outsider matrix per function, plus the R5 re-check for deferred work.
3. **Audience writes and picker UI** behind `FES_THREAD_AUDIENCES`. New chats already get `workspaceId` (`sharing/chatCompany.ts`); admin read is limited by date, not by when stamping began (section 6, item 3). Tests: workspace member of A reads a Workspace chat, member of B denied, removed member denied, personal chat never changes audience without an explicit move.
4. **Selected people** (`threadParticipants`, "Shared with me" paginated list, full-history disclosure). Tests: participant reads and posts, turn runs as the poster with the poster's connectors, removal cuts access mid-turn (R5).
5. **Team admin screens and writers** (tables, helpers and the Team read grant are already in slice 1). Tests: only admins create, add, remove or archive; removal and archive revoke at once; chat tool and screen call the same internal mutations.
6. **Guests** (`threadGuests`, accept through Clerk-verified mirror, guest read view, email behind flag off, `threadGuestEvents`). Tests: wrong address, unverified address, forwarded link, expiry boundary, revoke, double accept, guest cannot reach any other thread, module, agent, settings or API; fetch never called with flag off. Guest post stays off until guest AI billing is decided.
7. **Admin read** (`adminReadThread`, open mutation, audit window, notices). Ships disabled; enabling is a separate reviewed commit after section 6. Tests: cross-workspace admin denied, platform admin denied, personal and pre-join chats denied, every open writes a row, admin never appears as a participant.
8. **Narrow the old share link** if David approves section 5's proposal.

## 10. Open decisions for David

Before slice 2 and 3:
1. Who leaves with a chat when its owner leaves the workspace: the chat stays in the workspace (company record) or follows the person? This design assumes it stays, readable by admins, and the departed person loses access. Cases to decide:
   - Today the owner rule comes first, so a departed owner keeps full access to a workspace chat, including when they now hold an active seat in another workspace. If the chat stays with the company, ownership must transfer (to whom: an admin, the workspace owner?) or the owner rule must also require an active seat in `thread.workspaceId`.
   - Personal chats (no `workspaceId`) always stay with the person.
   - Built, and off: the second choice (the owner rule also requires an active seat) is `FES_CHAT_OWNER_NEEDS_SEAT=on`. Before turning it on, decide what happens to share links the person already made: they still open, and the person can no longer reach the chat to turn them off.
2. Do new chats of a workspace member land in the workspace by default (admin readable after the notice), or start personal? Built as the workspace (the Captain's call, Dec 29, following the decided label). Nothing made before a company's notice can become admin readable, so starting personal instead is still open to David.
3. Do Team and Workspace audiences let members post, or only read? Owner/Participant/Viewer roles are not decided.

Before later slices:
4. Owner/Participant/Viewer roles (leaning, not confirmed).
5. Company vs personal defaults for settings and modules (purchasing chat's area, but it affects default audience).
6. Guest AI billing and caps; guest posting waits on this.
7. Public snapshot links (off; not decided).
8. Record snapshots in shared chats (proposal only).
9. Notice period and member-visible audit for admin read (section 6, items 3 to 5).
10. Narrowing the existing share link in invite-only mode (section 5).
11. Leaning items: a free verified account to view a private invite; "Shared with me" persisting after leaving; optional onboarding and beta application for invitees; the one-question share prompt (invite to workspace vs share this chat).

## 11. Risks

- **Silent exposure through stamping.** A chat with a `workspaceId` is one admin read could cover. Mitigation: no backfill, a test that existing chats never gain the field, admin read unbuilt, and its date rule already in code (section 6, item 3).
- **Missed call site.** One hand-written owner check left behind either blocks a participant or, worse, a widened copy leaks. Mitigation: the coverage test (explicit list, fails on anything new), the 4.2 list as a flag-on gate, and the owner/reader/outsider matrix.
- **Whose tools run.** A participant's message must run the turn with the poster's identity, agent permissions, connectors and quota, never the owner's. Mitigation: slice 4 tests assert the actor on every tool call and approval.
- **Memory and search leakage.** Owner memory and history search read the owner's threads; once others post there, their words could flow into the owner's memory. Mitigation: memory indexes only the owner's own messages in shared chats [proposal].
- **Reactive cost (R1).** Shared lists must be indexed and paginated; participant changes must not invalidate the owner's sidebar query.
- **Guest token handling.** Raw tokens in logs, referrers or analytics. Mitigation: hash at rest, no logging, `Referrer-Policy: no-referrer` on the accept page, tests from beta-core-sources P0 rows.
- **Stale identity.** Webhook mirror lag after an email change lets a guest keep access briefly. Mitigation: re-check the mirror on each guest read; documented freshness window.
- **Merge collisions.** Schema spreads and `_generated` are merged at integration by the lead. Mitigation: all additions optional and in `sharing/tables.ts` plus three thread fields; new thread indexes staged.

## 12. Storage provenance: prerequisite before the audience flag goes on

**Status: met on `fes/upload-ownership-next` (2026-12-24). `FES_THREAD_AUDIENCES` stays off; turning it on is still a separate decision.** Readers download stored attachments through `/sharing/attachment`, so every storage id a client names must provably be that person's upload first.

The gap it closes (on main before this): Convex upload URLs carry no owner, and `sendUserMessage`, `messageQueue.enqueue`, `attachmentMarkdown.convert`, `transcription.transcribe` and the integration and skill branding fields (`logoId`/`bannerId` on `integrations:create/update`, `skills:create/update`) accepted any storage id. Storage URLs embed the id and store listings and share pages hand some out, so a caller who learned an id could attach it, read it back as markdown, delete it through transcription, or put it on their own listing and delete it by replacing or removing that listing.

Chosen design (option A, served through the legacy function names so no client changes; code in `convex/uploads/ownership.ts`):
- **The server records the uploader in the request that stores the file.** `messages:generateAttachmentUploadUrl` and `integrations:generateUploadUrl` keep their names, no-arg shape and string return, but now return a one-use URL to this deployment's `POST /uploads/file?ticket=...` instead of a raw storage upload URL. The ticket (32 random bytes, only its SHA-256 stored in `uploadTickets`) is bound to the signed-in caller and expires after 1 hour, like Convex's own upload URLs. The route refuses a `Content-Length` over 20 MiB (the composer's per-file cap) before anything else, spends the ticket, re-checks that the ticket's owner still has access (`isStillAllowed`: public mode, platform admin or an active seat; a member removed after asking for the URL gets 403 and nothing stored), reads the body as a stream with a running byte count (413 at 20 MiB + 1, so a chunked body with no length never sits whole in memory), stores it and inserts the `uploads` row for the ticket's owner, then answers `{ storageId }` exactly like a storage upload URL. Recording re-checks access too; if recording fails after the file was stored, the route writes an already-expired row for it (`recordOrphanUpload`: never claimable, swept on the next run), then tries to delete the file and answers 500. If that delete also fails (logged as `upload_discard_failed`), the sweep still removes the file. Concurrent redemptions of one ticket: exactly one stores a file (the spend is one transaction). CORS is open (`*`, no credentials): the ticket is the credential.
- **Old tabs keep working with no change.** The composer, voice input and console branding fields all do the same thing: get a URL, POST the file, read `{ storageId }`, send. An old tab runs that against the new URL and the send finds a row naming its user. Tested end to end (`convex/uploads/ownership.test.ts`, "old client sequence"). The only break is a raw storage URL issued before deploy and POSTed after: that file has no row and its send answers "That file isn't available. Attach it again." (one time, within the hour around deploy).
- **Every client-named storage id is checked** (`claimUploads`): the file needs an `uploads` row naming the caller and must still exist. A row never attached to anything must be used within 24 hours (`UPLOAD_CLAIM_WINDOW_MS`, `UPLOAD_EXPIRED` after). Why 24 hours when tickets last 1 hour: the ticket is a bearer credential for writing a file and is asked for right before each upload, so it stays short; the claim window covers a file that is already stored and owned, sitting as a composer draft in an open tab, and main never expired drafts. A day keeps those sendable and still lets the sweep reclaim files nobody sent. A file with no row (stored before this shipped) can't be claimed by anyone (`UPLOAD_NOT_AVAILABLE`). Send and queue in the web app show the server's message for both codes instead of the generic retry toast (`apps/v2/lib/upload-errors.ts`, used in `components/chat-view.tsx`); tabs still running the old bundle keep the generic toast until reload. The composer checks the size of what actually goes up (after image compression) before asking for a URL, flags an image it can't compress (GIF and similar) over the limit on the chip, and maps a 413 to the same text: "This file is 23 MB. The limit is 20 MB." The limit lives in `convex/uploads/limits.ts`, imported by both the route and the composer. Call sites: send, integration and skill create, and update when the logo or banner changes (the file already on the row needs no claim), which mark the file attached; enqueue, convert and transcribe check ownership without marking it. A queued file is marked attached only in the drain write that actually sends it. While it waits, enqueue puts a hold on its upload row (`queuedHolds`, one per live queued turn, on every recorded file the turn names, attached or not). The sweep skips held rows, so a draft queued at 23h59m survives until its turn, and a lock or purge never deletes a held file. Send, cancel, a drop (chat locked or gone) and chat deletion each release their hold; a cancelled or dropped turn then leaves the file sweepable. If a queued file's bytes are gone anyway when drain reaches it, the turn never sends silently: drain writes the message with that file shown as skipped (no dead link) and a failed reply reading "That file isn't available. Attach it again." (`UPLOAD_NOT_AVAILABLE`), starts no reply, and moves on to the next queued message. Pre-ship queued files (no upload row) send as before. Edit, retry and branch reuse files already in the caller's chat without claiming, so they work for old files too.
- **Server-made files** are stored together with their pending row, in one mutation, before their id is published (`inference:storeGeneratedImage` for in-stream images, `uploads/ownership:storeServerFileInternal` for the background `imageWorker`; images over 8 MiB are stored first and registered in the very next call). A generated image is marked attached only in the same write that puts it on its message: `inference:attachGeneratedImage` (in-stream images) and `inference:finalizeLastPendingImage` (the background paint, which passes its storage ids). A late paint for a reply that was retried (new stream id) or deleted is dropped without marking, so the sweep reclaims it.
- **Deletes never remove a file recorded as someone else's**: incognito purge, locking a chat and transcription cleanup. Replacing, clearing or removing a logo or banner (integrations, skills, the admin `composio:removeListing`) never deletes bytes at all, since the file can be another field, listing, chat or queued turn's; those bytes stay as orphans. Transcription cleanup deletes only the caller's never-attached, unheld, chat-free, non-branding clip. A lock or purge also never deletes a file with no row (nothing proves whose it is) or one used as a logo or banner (`uploads.branding`).
- **A lock or incognito purge keeps a file another chat still shows** (a branch copy, a re-send, a generated image in an image phase; phase storage ids are written only by the server). Each `uploads` row lists the chats its file was put in (`threadIds`), and `releaseThreadFiles` deletes the bytes only when none of those chats still shows them; otherwise it just drops the locked or purged chat from the list. A file a queued turn names is kept too: its hold, and, in case older code queued it without one, a bounded read of the owner's queued turns. Cancelling the last hold on a file no chat shows any more deletes it unless another queued turn or a logo still uses it. Files from before tracking (a row with no `threadIds`) are never deleted by a lock or purge, since only a complete read of every chat and queued turn the owner has could prove nothing else shows them. The check never uses more than the transaction's read budget minus a 4 MiB reserve, and anything it can't clear is kept. Details and leftovers: convex-standard section 8. Fallback: set `FES_UPLOAD_REFERENCE_DELETES=off`, which needs no deploy; never deploy `fes/upload-lifecycle-rollback` ([Upload fallback](convex-standard.md#upload-fallback-turn-file-deletes-off)). A raw revert to 18f0460 or earlier is PROHIBITED: it ignores the switch, deletes shared attachments on lock and purge, and its strict validators reject the new rows. If code that can lose tracking ever ran: set the switch before deploying this code again, keep it through `uploads/migrate:untrackAfterRollback` (fixed cutoff at its start) until `uploads/migrate:trackingHealth` with `before` set to that cutoff reads tracked 0 on every page and isDone true (Convex pagination cursor; continue with `continueCursor`; a retried repair passes that same cutoff back as `cutoff` and keeps it as `before`), with old writers drained before the repair starts since creation time is not commit order, and unset it only after every page has reloaded and no old writer is left. The never-attached sweep is not gated by it. A rollback that already happened can only limit further loss; deleted bytes can't be recovered. Runbook details: convex-standard section 8.
- **Volume limit** (option C, count only): at most 200 unexpired tickets per person (`UPLOAD_LIMIT`). Expired tickets don't count, and each file, voice clip or logo uses one, so this is well above heavy normal use.
- **Orphans**: the `sweep orphan uploads` cron (every 15 minutes) deletes files never attached within the claim window and not held by a queued turn (file and row) and tickets that expired over an hour ago, at most 200 of each per run (800 an hour, 19,200 a day). That hourly capacity is kept above one person's ticket cap (a test checks the relation), so one person's never-sent uploads can't outpace it. Attached files are never swept.

Why not option B (a receipt token handed to `register`): it binds the ticket, not the bytes, so a leaked fresh id could be paired with someone's own token. Here the id comes into existence inside the request that records its owner, so there is nothing to pair. The earlier `uploads/ownership:register` mutation and first-use claim window are gone (they never reached main, so no tab calls them).

Remaining limits: files stored before this shipped have no row and stay unclaimable through the checks above (they keep working where a flow reuses them without claiming); there is no per-byte limit; the 64 MiB Convex runtime memory bounds the route, which holds at most one 20 MiB body (chunks plus the assembled blob).

## 13. Intentional behavior changes that ship with the flag off

Everything else on this branch is inert until `FES_THREAD_AUDIENCES` is on. These change live behavior on purpose:
1. `threads:shareThread` refuses incognito chats, and old tokens on incognito chats stop redeeming and forking (section 5). The same goes for an incognito chat's documents and visuals: `getSharedDocument`/`getSharedArtifact` (behind `/doc` and `/visual`) return null, new ones get no token at creation, and `ensureDocumentShareId` refuses. Owners still see an incognito chat's documents and visuals (`getDocument`, `getHtmlArtifact`, `getThreadArtifacts`), content intact, but with `shortId: null` (visuals only with `sandboxedPreview: true`, see item 7): Copy link is hidden, the panel doesn't try to mint, and Open in new tab shows a fixed wrapper page that runs the artifact only in an iframe sandboxed like the panel (`allow-scripts allow-pointer-lock`, never `allow-same-origin`). Main opened unlinked artifacts as a raw blob page with the app's origin; downloads are still a plain file save.
2. `membership/members:remove` deactivates the person's team rows in the same mutation (no teams exist in production yet, so nothing changes until teams ship).
3. Documents and visuals live only as long as their chat (`artifactParent.ts`): with the chat missing (deleted, purged, never existed) a late stream can't create, patch, finalize or edit one, links don't open, `ensureDocumentShareId` refuses even when a token exists, and the owner's `getDocument`/`getHtmlArtifact` return null. Manual edits (`updateDocumentContent`) refuse an orphan with "Document not found". Main saved a late visual into a purged incognito chat with a working link.
4. `GET`/`HEAD`/`OPTIONS /sharing/attachment` exist but answer 404 (preflight 204) while the flag is off. The route checks the flag before anything else and never uses the bootstrapping guard, so a seatless platform admin gets no seat from it. With the flag on: 401 without a token, 403 without an existing active seat. `HEAD` checks the rate limit without writing; only `GET` spends it, pruning old counter rows (at most 20) only after the quota check passes. Artifact tokens on normal chats (`/doc`, `/visual` short ids) are unchanged.
5. The message queue asks for `manage` instead of `post`; both are owner only today, so this is a label, not a change in who can use it.
6. `membership/members` last-owner check reads the new `memberships.by_workspace_status_role` index (active owners, `take(2)`) instead of the first 1,000 seats, so removed rows can no longer hide an owner and wrongly refuse a removal or downgrade. The index definition is identical to the one on `fes/paginate-lists`.
7. Old browser tabs fail closed on visual HTML without a working link. A tab opened before deploy runs the old UI, which opens a linkless visual as a raw page with the app's origin. So `html:getHtmlArtifact`, `threads:getThreadArtifacts` (visuals) and `threads:getSharedThread` (visuals) take an optional `sandboxedPreview: true`. Without it they return null or leave out any visual that has no usable link: incognito chats, rows from before tokens. With it they return the content with `shortId: null`, and the new UI opens it only in the sandboxed wrapper. Every app call passes it (a source scan in `apps/v2/lib/html-export.test.ts` enforces this). Tokened visuals on normal chats are identical either way. Visible to old tabs only: a tokenless visual on a normal chat no longer shows in the old card, files list or share page until reload.
8. Upload provenance (section 12): uploads go through `POST /uploads/file` (same function names and return shape), every client-named storage id must be the caller's recorded upload, a never-attached upload expires after 24 hours and is swept, and deletes never remove a file recorded as someone else's. Users see it only as "That file isn't available" when a new send, enqueue, conversion, transcription or branding change names a file stored before deploy.

**Incognito, flag off: what can be newly created or opened, compared with main?** Nothing new; four things main allowed are now refused.
- Thread share link: create refused (main minted one); an old token no longer opens (main opened it).
- Document and visual links: no token minted at creation or by `ensureDocumentShareId` (main minted both); old tokens no longer open (main opened them).
- Fork from a share link: refused (main forked it). Branching was already refused on main.
- Downloads: `/sharing/attachment` answers 404 to everyone; main has no such route. The owner's own attachment URLs are unchanged.
- Queue: owner only, same as main.
- Team and audience: nothing can create a team, add a member or set `audience`/`teamId` (no public function writes them), so nothing to open.
- Admin read: off (`ADMIN_READ_SHIPPED` false, no public function); no audit rows are written.
The rollout matrix (`convex/sharing/rolloutMatrix.test.ts`) checks this against main on the legacy signatures: the incognito thread, document and visual token reads and the document and visual token reads for a deleted chat go from data to null, and old-client reads drop incognito, tokenless and orphaned visual HTML (item 7). Capable-call probes (`sandboxedPreview: true`) check that only the owner gets that content, with `shortId: null`. Nothing else changes.
