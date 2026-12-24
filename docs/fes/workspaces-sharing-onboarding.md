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
| `workspaceId` | `v.optional(v.id("workspaces"))` | Absent: personal chat (all existing chats). Present: the workspace that governs audience and admin read. | 1 |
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
2. Owner (`thread.userId === userId`): allow every capability. This is today's rule and stays first.
3. `manage` (rename, delete, share, lock, audience, rollback, model, agent) is owner only. [OPEN] whether an Owner/Participant/Viewer role model changes this.
4. Everything below runs only when `FES_THREAD_AUDIENCES` is exactly `on` (default off). Flag off: deny `flag_off`. Slice 1 ships with it off, so behavior is owner only.
5. Personal chat (no `workspaceId`) or a locked or incognito chat: deny. Locked and incognito chats are never shared.
6. The caller's active seat (`activeMembershipFor`) must be in `thread.workspaceId`, otherwise deny `cross_workspace`. No exception for platform admins.
7. Audience grants (read only): `workspace` for any active member of the chat's workspace; `team` for an active member of `thread.teamId` (via `isTeamMember`) when that team is in the chat's workspace; `selected` once slice 4 adds participants (denied `not_granted` until then). [OPEN] whether Team and Workspace audiences also grant `post`.
8. Guests (slice 6) match on `threadGuests.by_subject` plus the thread id, accepted and unexpired, and the guest's mirrored verified email still equal to the invite email. Guests never pass rule 6; they are not workspace members.

Admin read is a separate function, `adminReadThread`, never a branch of `decideThreadAccess`. It requires: the caller is admin or owner of `thread.workspaceId`; the chat has a `workspaceId` (personal chats are never admin readable); a live `adminReadAudit` row; and the hard-coded `ADMIN_READ_SHIPPED = false` constant flipped in a reviewed commit after the announcement (section 6). An env flag alone can never turn it on. It returns read-only data and never adds the admin as a participant.

Deferred work (R5): every scheduled turn, title job, approval and tool call that acts for a poster re-checks `decideThreadAccess(…, "post")` for that poster at run time, next to `isStillAllowed`.

### 4.1 Call sites it must cover

Capability in brackets. "Slice 1" means wired in this branch; the rest move in slice 2 with a lint test that fails on a new hand-written `thread.userId !==`.

threads.ts:
- `getOwnedThread` [manage] (slice 1): `updateThread`, `regenerateTitle`, `setPinned`, `setFolder`, `setModel`, `deleteThread`, `shareThread`, `unshareThread`, `branchThread`, `rollbackToMessage`.
- `getThreadArtifacts` [read] (slice 1).
- `listForCurrentUser`, `runningThreadIds`: owner index listing, unchanged; shared chats get their own paginated "Shared with me" query (slice 4).
- `purgeIncognito`: owner only, unchanged (incognito is never shared).
- `getSharedThread`, `forkSharedThread`: share-link path, separate and unchanged (section 5).

messages.ts:
- `getOwnedThread` (slice 1) feeds `listForThread` [read], `sendUserMessage` [post], `updateUserMessage` [post plus author], `prepareAssistantRetryFromUser` [post], `resetAssistantMessage` [post], `answerQuestionPhase` [post], `updateAssistantMessage` [post], `getOwnedMessage`. Slice 1 keeps one capability per helper call site and the owner-only result.
- `getStreamBody` [read]: today checks `message.userId`; a reader of someone else's live reply needs the thread check (slice 2).
- `recentUsage`: the caller's own usage, not thread access.

messageQueue.ts `ownedThread` (slice 1): `listForThread` [read], `enqueue` [post], `remove` [post plus own item].
compaction.ts `getOwnedThread` (`compactThread`) [manage]; internal `getCompactionPayload`, `getThreadForCustomer` stay owner and billing scoped.
lockedThreads.ts (`getOwnedThread`, `turnPreflight`): owner only forever.
agents.ts `setThreadAgent` [manage], `threadAgent` [read] (slice 1).
agentApprovals.ts lines 63 and 174: approval belongs to the poster who triggered it; add the thread check at consume time.
inference.ts line 107 (stream HTTP, `assistant.userId`) and line 1831 / `membership/turnAccess.threadOwnerStillAllowed`: turn runs as the poster; re-check per R5.
documents.ts `getDocument`, `ensureDocumentShareId`, `updateDocumentContent`; html.ts `getHtmlArtifact`; artifactData.ts lines 107 and 121: artifacts are owned by `userId` today; readers of a shared chat need `read` through the artifact's thread.
Owner-only by design, never widened: userMemory.ts line 110, memoryIndex.ts line 216, historySearch.ts line 133, suggestions/generate.ts, folders.ts line 109, artifactBackfill.ts (system).
serviceRequests/requests.ts line 76 belongs to the service requests module; it keeps its own record permission.

## 5. Existing share links

[decided] Current links stay exactly as they are in slice 1 (`shareId`, any member in invite-only mode, anyone in public mode).
[decided] Guest invites replace the broad link for sending a chat to one outside person.
[OPEN] Public snapshot links: not decided; nothing builds them.
[proposal] Once guests ship, narrow `getSharedThread` in invite-only mode to members of the sharer's workspace, and say so in the share popover. Needs David.

## 6. Announcement before admin read turns on

Admin read stays disabled (`ADMIN_READ_SHIPPED = false`) until all of this ships and David says go:
1. Audience pill on every workspace chat reads "You and workspace admins" for Private. Personal chats read "Only you" because no admin can read them.
2. A one-time in-app notice to every active member of each workspace, explaining that admins can read workspace chats, that pre-join chats stay personal, and how to keep a chat personal. Acknowledgment stored per user and workspace (`adminReadNotices` table, slice 7).
3. Admin read applies only to chats created in the workspace after the notice date. [OPEN] whether to also cover chats created after the workspace existed but before the notice; this design says no.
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

1. **Schema and access function (this branch).** Optional `threads.workspaceId`, `threads.audience`, index; `adminReadAudit`; `sharing/threadAccess.ts`; `teams`, `teamMembers` and `sharing/teams.ts` (teamIdsFor, isTeamMember, addTeamMember, removeTeamMember) with the Team read grant; wire threads.ts, messages.ts, messageQueue.ts and agents.ts; `tests/threadAccessCoverage.test.ts` fails on any new hand-written owner check. Tests: existing threads (no new fields) behave identically for owner and stranger on every wired function; share links unchanged; decision function denies cross-workspace, personal, locked, incognito, platform admin; flag off denies everything but owner; admin read constant is false.
2. **Wire every call site.** Remaining list in 4.1 through the function. Tests: lint test that fails on `thread.userId !==` outside an allowlist; owner and stranger matrix per function.
3. **Audience writes and picker UI** behind `FES_THREAD_AUDIENCES`. New chats get `workspaceId` only after section 6 ships (stamping it is what makes a chat admin readable). Tests: workspace member of A reads a Workspace chat, member of B denied, removed member denied, personal chat never changes audience without an explicit move.
4. **Selected people** (`threadParticipants`, "Shared with me" paginated list, full-history disclosure). Tests: participant reads and posts, turn runs as the poster with the poster's connectors, removal cuts access mid-turn (R5).
5. **Team admin screens and writers** (tables, helpers and the Team read grant are already in slice 1). Tests: only admins create, add, remove or archive; removal and archive revoke at once; chat tool and screen call the same internal mutations.
6. **Guests** (`threadGuests`, accept through Clerk-verified mirror, guest read view, email behind flag off, `threadGuestEvents`). Tests: wrong address, unverified address, forwarded link, expiry boundary, revoke, double accept, guest cannot reach any other thread, module, agent, settings or API; fetch never called with flag off. Guest post stays off until guest AI billing is decided.
7. **Admin read** (`adminReadThread`, open mutation, audit window, notices). Ships disabled; enabling is a separate reviewed commit after section 6. Tests: cross-workspace admin denied, platform admin denied, personal and pre-join chats denied, every open writes a row, admin never appears as a participant.
8. **Narrow the old share link** if David approves section 5's proposal.

## 10. Open decisions for David

Before slice 2 and 3:
1. Who leaves with a chat when its owner leaves the workspace: the chat stays in the workspace (company record) or follows the person? This design assumes it stays, readable by admins, and the departed person loses access.
2. Do new chats of a workspace member land in the workspace by default (admin readable after the notice), or start personal? The decided label suggests workspace; confirm, because this is what makes chats admin readable.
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

- **Silent exposure through stamping.** Writing `workspaceId` on a chat is what makes it admin readable. Mitigation: no backfill, no stamping until section 6, a test that existing rows never gain the field.
- **Missed call site.** One hand-written owner check left behind either blocks a participant or, worse, a widened copy leaks. Mitigation: slice 2 lint test plus the owner/stranger matrix.
- **Whose tools run.** A participant's message must run the turn with the poster's identity, agent permissions, connectors and quota, never the owner's. Mitigation: slice 4 tests assert the actor on every tool call and approval.
- **Memory and search leakage.** Owner memory, history search and suggestions read the owner's threads; once others post there, their words could flow into the owner's memory. Mitigation: memory indexes only the owner's own messages in shared chats [proposal].
- **Reactive cost (R1).** Shared lists must be indexed and paginated; participant changes must not invalidate the owner's sidebar query.
- **Guest token handling.** Raw tokens in logs, referrers or analytics. Mitigation: hash at rest, no logging, `Referrer-Policy: no-referrer` on the accept page, tests from beta-core-sources P0 rows.
- **Stale identity.** Webhook mirror lag after an email change lets a guest keep access briefly. Mitigation: re-check the mirror on each guest read; documented freshness window.
- **Merge collisions.** Schema spreads and `_generated` are merged at integration by the lead. Mitigation: all additions optional and in `sharing/tables.ts` plus three thread fields; new thread indexes staged.
