# Workspaces, modules and sharing: shared shapes

Status: the shapes below are in the schema as of the first schema PR (section 10). Nothing reads or writes the new ones yet, except the audit log (section 7), which is written and not read. Checked against the Release 7 build, `b321495`, on Dec 27, 2026 (UTC). Owner: workspace-shapes (FESA-19).

Scope: backlog items 4 to 9 (workspaces, onboarding chat, modules, chat sharing, email guests, admin read). The design they follow is `docs/fes/workspaces-sharing-onboarding.md` (Dec 24). Open questions in that doc stay open: each becomes an options doc under `docs/fes/cloud/decisions/`, and nothing is built on a guess.

## 1. Rules every item follows

1. **One lookup for the caller's workspace.** Use `requireMember` or `activeMembershipFor` in `packages/backend/convex/membership/guard.ts`. A person holds one active seat today. Nothing stores a "current workspace". Every workspace-scoped row stores `workspaceId` itself, so allowing several seats later changes one lookup.
2. **Schema changes are additive.** New tables, new optional fields, wider lists of allowed values. No required field without a default, no removed field or index, no destructive migration.
3. **A new field or value ships before anything writes it.** Once a row holds one, Convex refuses to go back to a schema without it, so a rollback has to land on a version that already has it. Rows in a new table don't block a rollback. Both were tried on a local backend.
4. **Schema files have one owner.** `schema.ts`, `validators.ts`, and every `tables.ts` and table `validators.ts` in the item folders change only through workspace-shapes. An item thread sends the exact field or a patch. Two exceptions. The workspaces thread edits the invite tables (`invites` and the new `inviteLinks`) itself while it builds the email invite, and says what it adds. A validator that only describes what a function takes or returns changes with that function, by its owner: `moduleNameValidator`, `modulePreferencesValidator` and `placementValidator`.
5. **New index names list every field:** `by_<field>_and_<field>` (Convex guideline). Existing names stay as they are.
6. **An index on a table that can be large ships staged,** one release before anything reads it. A staged index can't be queried, in production or in convex-test.
7. **Flags default off** and are on only when exactly `on`: `FES_THREAD_AUDIENCES`, `FES_CHAT_OWNER_NEEDS_SEAT`, and once guests are built `FES_THREAD_GUESTS` and `FES_GUEST_INVITE_EMAIL`. Admin read stays behind the code constant `ADMIN_READ_SHIPPED = false`.
8. **Chat and screens call the same internal functions**, so each permission check exists once.

## 2. Workspace model (item 4)

- Kinds: `company`, `brand`, `personal` (an independent's own workspace), plus the existing `platform`. All are peers. No parent or child link between workspaces is decided.
- A row without `kind` reads as `company`.
- The creator gets a seat with role `owner`. `workspaces.ownerUserId` records who created it and is never used for a permission check: checks read the seat's role.
- An access request may say what the person is setting up: optional `accessRequests.workspaceKind` (`company`, `brand` or `personal`, never `platform`). Absent reads as a company.
- `workspaces.updatedAt` is when the name or kind last changed. Absent until the first change.
- Approving a request sends an invite, and the person gets their seat by accepting it (`membership/approvals.ts`). `invites.accessRequestId` says which request an invite answers. If an account made that request, only that account can use the invite. The request is `invited` until they join, then `approved`.
- Approving knows about kinds, so `brand` and `personal` can be written once something asks for them. A new workspace gets the kind on the request. Nobody can be added to the platform workspace or to a personal one, and the approve form (`apps/v2/components/team/team-parts.tsx`) leaves both out.
- Open, with the workspaces thread as an options doc: one person in several workspaces, with a switcher, as in Slack, Linear or Notion. The tables already allow it. The code gives each person one active seat, so a sole owner can't join another workspace today.

## 3. Roles and permissions

| Who | What it is | Can |
|---|---|---|
| `owner` | seat role, the creator | everything an admin can, plus grant or remove owners |
| `admin` | seat role | invite and remove members and admins, manage teams, decide each member's module access |
| `member` | seat role, the default for invitees | use the modules an admin left on, own and share their chats |
| guest | a verified email on one chat, no seat | read that one chat |
| platform admin | Clerk ids in `FES_PLATFORM_ADMIN_USER_IDS` | decide access requests; no access to another workspace's chats |

Teams and guests aren't built yet: their tables exist, and nothing creates a row.

Personal sidebar choices never grant anything. The role list is `Role` in `membership/permissions.ts`, next to one table that says who can do what in Orders, in Requests and on the Team page. New checks read that table with `roleAtLeast`, from the same file.

## 4. Modules (items 5 and 6)

- Keys: `orders`, `requests`, `agents`, `integrations` (`moduleKeyValidator` in `workspaceModules/tables.ts`).
- `moduleNameValidator` is what an admin can switch today: all four. A new module joins it together with the server checks that enforce it, not before.
- Storage is one row per member per workspace in two tables: `workspaceModules` (what an admin allows) and `modulePreferences` (what the member shows). `agents` and `integrations` are optional on both. Missing means the module's default, which is on, so rows from before the switch take nothing away.
- Owners and admins always have every module.
- The registry is `workspaceModules/registry.ts`, owned by the modules thread and arriving in fes-ai#38. Every key the server accepts needs an entry there, or the typecheck fails. Icons and routes stay in apps/v2.
- Onboarding chat keeps its setup questions on its own side, in a table typed by the module key. It calls the same `modulePreferences` functions the Settings card uses.
- The server gate is `requireModule` in `workspaceModules.ts`. Hiding a tab is never the only barrier. Agents checks in `agents.ts` instead. While it's off for someone, its reads answer with nothing and its changes are refused, so their chats carry on as the regular assistant.

## 5. Sharing and guests (items 7 and 8)

- Private by default. Audiences: `private`, `selected`, `team`, `workspace` (`threads.audience`, absent reads as private). A chat with no `workspaceId` is personal and has no audience.
- Sharing shares the whole history, after a clear disclosure.
- One model for every audience: one decision function (`decideThreadAccess` in `sharing/threadAccess.ts`) and one reader payload (`formatMessageForViewer` in `sharing/viewer.ts`). Guests and admin read will reuse the payload. Nobody forks a second decision or a second payload.
- **Selected people: `threadParticipants`.** One row per chat and person, ever. Removing sets `active` false, adding again reactivates the row, like `teamMembers`. Only members of the chat's workspace.
  - `by_threadId_and_userId`: this person's row for a chat. To let them read it, check `active` and their current seat too: someone removed from the chat keeps a row with `active` false.
  - `by_threadId_and_active`: who the chat is shared with.
  - `by_userId_and_workspaceId_and_active_and_addedAt`: "Shared with me", latest first, and the cleanup when a seat ends. Nothing caps how many chats a person is on, so that cleanup runs in batches.
- **Guests: `threadGuests`.** One outside person, one chat, by email, verified through the Clerk mirror. No seat, and no `memberships` or `threadParticipants` row. Stored as pending, accepted or revoked. Expired is worked out from `expiresAt`, never stored.
  - Access ends on removal, lock, delete, the inviter losing access, or a changed verified email.
  - Still open, for the email-guests thread's options doc: who may invite (the plan is the chat's owner only), and whether an accepted guest's access also ends on a date (section 4, rule 8 of the design says it does).
  - One address can have two accepted rows for a chat, for example when someone recreates their account. The check compares `acceptedSubject` and never assumes a single row.
  - The row logic will live in `guests/access.ts` as a helper. The chat-sharing thread will call it from `decideThreadAccess` (`via: "guest"`, read only).
### Which company a chat belongs to

`threads.workspaceId` records it. The server writes it from the person's active seat when the chat is made (`newChatCompany`, `sharing/chatCompany.ts`), and never takes it from the browser.

- A new chat, a branch and a copy of a shared chat get the company of whoever makes them, not the source's.
- Someone with no seat gets none. So do incognito chats and chats that start locked. Locking a chat takes it out of its company for good: unlocking doesn't put it back.
- Chats made before this have none and stay personal. There is no backfill, and nothing adds the field to an existing chat.
- Anyone but the chat's own person needs a seat in that company to read it through an audience (`decideThreadAccess`).
- Share links are the exception. A link is something the person chose to hand out, so the company on a chat doesn't change who opens one.
- `tests/threadCompanyCoverage.test.ts` lists every place that makes a chat, and fails on a new one that isn't listed.
- Whether someone who left a company, or moved, keeps opening the chats they made there is not decided. `FES_CHAT_OWNER_NEEDS_SEAT` set to `on` closes them: lists, transcript, files, search, memory, live data and new replies. It is off, so today they keep opening them. A new way for a person to open their own chat asks `closedToOwner` or goes through `decideThreadAccess`; `sharing/chatOwnerSeat.test.ts` tries each one.
- With it on, share links that person made before still open, and they can't turn them off: the chat is closed to them. What they already saved (memories, copies, downloads) stays theirs.

The company is recorded before any admin read notice. What keeps those chats unreadable is the rule in section 6.

## 6. Admin read (item 9)

- A separate function, never a branch of `decideThreadAccess`. Read only, own workspace only, never personal, locked or incognito chats, no platform admin exception.
- `adminReadAudit` in `sharing/tables.ts` is unchanged. Queries can't write, so an open mutation writes one row with a short window, and the read queries require a live row for that admin and chat.
- Which chats it may ever cover is one function, `adminReadMayCover` (`adminRead/coverage.ts`): that company's chats made after its announcement date, holding no message written before it, so a later branch or copy of an older chat stays out. No announcement, no chats. Admin read must ask it.
- The notice: `adminReadAnnouncements` holds one date per workspace, `adminReadNotices` holds one row per person and workspace once they acknowledge it. The tables don't enforce "one", so the code that writes them looks for an existing row first.

## 7. The audit log

`workspaceEvents` records who changed what in a workspace, one row per change. It starts empty: changes made before it shipped were never recorded.

- Write a line with `recordWorkspaceEvent` (`workspaceEvents/record.ts`), in the same mutation as the change, after the write, and only when something changed. The helper fills in names as they are at that moment.
- The kinds are in `workspaceEvents/validators.ts`: joined, left, removed, role changed, module switched, workspace renamed, and an invite sent, cancelled or given another role. A new kind ships before anything writes it (rule 3). Ask workspace-shapes for one.
- Written today: joining (`activateSeat`, which names the person who joined), leaving, removing, role changes, module switches, workspace renames, and invites that are sent, sent again, given another role or cancelled. When a new invite raises a member's role, the line names whoever sent the invite. Approving an access request is an invite sent by the approver.
- Before approvals became invites, approving someone seated them at once. Those older lines name the approver as the one who did it, and stay as they are.
- An invite that FES AI withdraws itself adds no line. It does that when the person has joined, left, been removed or been given a lower role, which the log already shows, and when someone approved asks for a new invite. At the limit of 200 open invites it also withdraws ones that no longer work.
- It never holds chat text. Admin reads of private chats stay in `adminReadAudit`, because those rows also grant the read.
- Nothing reads it yet. The page for owners and admins needs a design first.

## 8. Usage pooled per workspace

Built in `freeTier/`, with no schema change. A workspace's active members share one daily allowance: each of them brings `FES_FREE_DAILY_LIMIT` messages, and anyone can use any of them.

- There is no row per workspace. Each person's `user:<userId>` row in `freeUsageDaily` counts how many of the messages they bring are used, and a workspace's use is its active members' rows added up.
- A message comes out of the sender's own first, and then out of the teammate's with the most left.
- The workspace is the sender's active seat at send time, never `thread.workspaceId`. Someone with no seat has only their own.

## 9. Who owns which paths

Backend paths are under `packages/backend/convex/`. A folder that doesn't exist yet is created by its owner.

| Slug | Thread | Owns |
|---|---|---|
| workspace-shapes | FESA-19 | `schema.ts`, `validators.ts`, every `tables.ts` and table `validators.ts` in `membership/`, `sharing/`, `workspaceModules/`, `modulePreferences/`, `guests/` and `adminRead/`, all of `workspaceEvents/`, and this file |
| workspaces | FESA-23 | the rest of `membership/` (others send it `publicAllowlist.ts` entries), `apps/v2/components/team/` except the member-access and invite files |
| onboarding-chat | FESA-26 | `onboardingChat/`, `apps/v2/lib/onboarding-chat/`, `apps/v2/components/onboarding-chat/`; its own lines in `chat-view.tsx` (setup mount) and `composer.tsx` (question routing) |
| modules | FESA-29 | `workspaceModules.ts`, `modulePreferences.ts`, the rest of both folders, the sidebar, tab bar, module setup, member-access and module page files |
| chat-sharing | FESA-33 | the rest of `sharing/`, `shareLinks.ts`, `packages/backend/tests/threadAccessCoverage.test.ts` (others add their own line), the share UI |
| email-guests | FESA-37 | the rest of `guests/`, `apps/v2/app/guest/`, `apps/v2/components/guest/` |
| admin-read | FESA-41 | the rest of `adminRead/`, `apps/v2/components/admin-read/` |

Shared files with another owner: `packages/backend/vitest.config.ts` and every `package.json` (ci, FESA-22), `prompts.ts` (persona, FESA-35). In `_generated/api.d.ts` each thread adds only the lines for its own new modules.

## 10. The first schema PR

| Where | What it adds |
|---|---|
| `membership/validators.ts` | `brand` and `personal` in `workspaceKindValidator`; `requestableWorkspaceKindValidator` |
| `membership/tables.ts` | optional `workspaces.updatedAt` and `accessRequests.workspaceKind`; optional `clerkUsers.eventTimestamp`, asked for by clerk-sessions (FESA-54) to order two Clerk events that carry the same `updated_at` |
| `workspaceModules/tables.ts` | `moduleKeyValidator`; optional `agents` and `integrations` |
| `modulePreferences/tables.ts` | the same two optional fields |
| `guests/tables.ts`, `guests/validators.ts` | `threadGuests`, as email-guests wrote it |
| `adminRead/tables.ts` | `adminReadAnnouncements`, `adminReadNotices` |
| `sharing/tables.ts` | `threadParticipants` |
| `schema.ts` | optional `messages.fromSharedChat`, asked for by chat-sharing (FESA-33): marks messages copied from a shared chat |

All ten new indexes are on the four new tables, so none has existing rows to work through.

Held until an item thread starts the slice that needs it: staged `threads` indexes for the team list (`teamId`, `updatedAt`) and for one member's chats (`workspaceId`, `userId`, `updatedAt`), a table for guest visits, and turning on the already staged `by_workspace_audience_updated_at`.

### How a schema change is rehearsed

1. Push main to a local Convex backend and fill it through the real functions.
2. Record every row, every function's arguments and return shape, and the answers people of each role get.
3. Push the change on top and compare all three. The push log must list no deleted index.
4. Push main again, to know a revert still works.
