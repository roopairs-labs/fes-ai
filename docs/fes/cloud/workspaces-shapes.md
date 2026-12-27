# Workspaces, modules and sharing: shared shapes

Status: PARTIAL. Written Dec 27, 2026 (UTC) by workspace-shapes (FESA-19) and cut short by the stop order at 06:29 UTC. No schema or code has changed yet. Everything here was read from the code at `e0aac3d` or agreed with the item threads by message. Section 9 is the planned first schema PR, not done.

Scope: backlog items 4 to 9 (workspaces, onboarding chat, modules, chat sharing, email guests, admin read). The design these follow is `docs/fes/workspaces-sharing-onboarding.md` (Dec 24). Open questions in that doc stay open: they become options docs under `docs/fes/cloud/decisions/`, nothing is built on a guess.

## 1. Rules every item follows

1. **One lookup for the caller's workspace.** Use `requireMember` or `activeMembershipFor` in `packages/backend/convex/membership/guard.ts`. A person holds one active seat today. Nothing stores a "current workspace". Every workspace-scoped row stores `workspaceId` explicitly, so allowing several seats later changes one lookup.
2. **Schema changes are additive.** New tables, new optional fields, wider unions. No required field without a default, no removed field or index, no destructive migration. A wider union ships before anything writes the new value (Convex refuses a rollback once a row holds it).
3. **Schema files have one owner.** `schema.ts`, `validators.ts`, and every `tables.ts` and table `validators.ts` in the item folders change only through workspace-shapes. An item thread sends the exact field or a patch.
4. **New index names follow the Convex guideline:** `by_<field>_and_<field>`. Existing index names stay as they are.
5. **Flags default off** and are on only when exactly `on`: `FES_THREAD_AUDIENCES`, `FES_THREAD_GUESTS`, `FES_GUEST_INVITE_EMAIL`. Admin read stays behind the code constant `ADMIN_READ_SHIPPED = false`.
6. **Chat and screens call the same internal functions**, so each permission check exists once.

## 2. Workspace model (item 4)

- Kinds: `company`, `brand`, `personal` (an independent's own workspace), plus the existing `platform`. All are peers. No parent or child link between workspaces is decided.
- A row without `kind` reads as `company`.
- The creator gets a seat with role `owner`. `workspaces.ownerUserId` records who created it and is never used for a permission check: checks read the seat's role.
- Access requests may say which kind is being set up: optional `accessRequests.workspaceKind` (`company`, `brand` or `personal`, never `platform`).
- Open, with the workspaces thread as an options doc: one person in several workspaces (a sole owner cannot join another workspace today).

## 3. Roles and permissions

| Who | What it is | Can |
|---|---|---|
| `owner` | seat role, the creator | everything an admin can, plus grant or remove owners |
| `admin` | seat role | invite and remove members and admins, manage teams, decide each member's module access |
| `member` | seat role, the default for invitees | use the modules an admin left on, own and share their chats |
| guest | a verified email on one chat, no seat | read that one chat |
| platform admin | Clerk ids in `FES_PLATFORM_ADMIN_USER_IDS` | decide access requests; no access to another workspace's chats |

Owners and admins always have every module. Personal sidebar choices never grant anything. The role union is `Role` in `membership/guard.ts`; `roleAtLeast` is the one comparison.

## 4. Modules (items 5 and 6)

- Keys: `orders`, `requests`, and planned `agents` and `integrations`. The key list lives next to the storage (`workspaceModules/tables.ts`). Adding a module is a request to workspace-shapes (key plus storage field), then a registry entry by the modules thread.
- Storage stays one row per member per workspace in two tables: `workspaceModules` (what an admin allows) and `modulePreferences` (what the member shows). New modules are optional booleans on both. A missing value means the registry default, which is on for every module today, so existing rows stay valid and nobody loses access.
- Registry entry shape, owned by the modules thread in `workspaceModules/registry.ts`: `key`, `label`, `surfaces` (`chat`, `screen` or both), `defaultAccess`, `defaultVisible`. Icons and routes stay in apps/v2 in a map typed by the key, so a missing module fails the typecheck.
- Onboarding chat keeps its setup questions on its own side, in a table typed by the module key. It writes the same `modulePreferences` mutations the Settings card uses.
- The server gate is `requireModule` in `workspaceModules.ts`. Hiding a tab is never the only barrier.

## 5. Sharing and guests (items 7 and 8)

- Private by default. Audiences: `private`, `selected`, `team`, `workspace` (`threads.audience`, absent reads as private). A chat with no `workspaceId` is personal and has no audience.
- Sharing shares the whole history, after a clear disclosure.
- One model for every audience: one decision function (`decideThreadAccess` in `sharing/threadAccess.ts`) and one reader payload (`formatMessageForViewer` in `sharing/viewer.ts`). Guests and admin read reuse the payload. Nobody forks a second decision or a second payload.
- Selected people: planned table `threadParticipants` (section 9). Only members of the chat's workspace.
- Guests: one outside person, one chat, by email, verified through the Clerk mirror, no seat, no `memberships` or `threadParticipants` row. Table `threadGuests` as in the email-guests patch (`handoffs/workspace-shapes/email-guests-tables.patch` in the Captain's artifacts). Only the chat's owner invites or removes. Access ends on removal, lock, delete, the inviter losing access, or a changed verified email. Guest row logic lives in `guests/access.ts` as a helper; the chat-sharing thread calls it from `decideThreadAccess` (`via: "guest"`, read only).
- Stamping `threads.workspaceId` is what makes a chat admin readable. Nothing stamps it until the admin-read notice ships.

## 6. Admin read (item 9)

- A separate function, never a branch of `decideThreadAccess`. Read only, own workspace only, never personal, locked or incognito chats, no platform admin exception.
- Audit shape: `adminReadAudit` in `sharing/tables.ts` stays as it is (`workspaceId`, `threadId`, `adminUserId`, `action`, `at`, `expiresAt`, `reason?`). Queries cannot write, so an open mutation writes one row with a short window and the read queries require a live row for that admin and chat.
- Planned for the notice (section 9): `adminReadAnnouncements` (one row per workspace, the notice date) and `adminReadNotices` (one row per person and workspace).

## 7. Usage pooled per workspace

No schema change. The metering thread counts a workspace's free messages in a `workspace:<workspaceId>` row of `freeUsageDaily`, next to `user:<id>` and `global`. The workspace is the sender's active seat at send time, never `thread.workspaceId`. Someone with no seat keeps their own count.

## 8. Who owns which paths

| Slug | Thread | Owns |
|---|---|---|
| workspace-shapes | FESA-19 | `schema.ts`, `validators.ts`, every `tables.ts` and table `validators.ts` under `membership/`, `sharing/`, `workspaceModules/`, `modulePreferences/`, `guests/`, `adminRead/`, and this file |
| workspaces | FESA-23 | the rest of `membership/**` (others send `publicAllowlist.ts` entries to it), `apps/v2/components/team/` except the member-access files |
| onboarding-chat | FESA-26 | `apps/v2/lib/onboarding-chat/**`, `apps/v2/components/onboarding-chat/**`, `convex/onboardingChat/**`; the setup mount in `chat-view.tsx` and the question routing in `composer.tsx`, as additive line-scoped edits |
| modules | FESA-29 | `workspaceModules.ts`, `modulePreferences.ts`, the rest of both folders including `registry.ts`, the sidebar, tab bar, module setup, member-access and module page files |
| chat-sharing | FESA-33 | the rest of `sharing/**` (`threadAccess.ts`, `viewer.ts`, `teams.ts`), `shareLinks.ts`, `tests/threadAccessCoverage.test.ts`, the share UI |
| email-guests | FESA-37 | the rest of `convex/guests/**`, `apps/v2/app/guest/**`, `apps/v2/components/guest/**` |
| admin-read | FESA-41 | the rest of `convex/adminRead/**`, `apps/v2/components/admin-read/**` |

Shared files with another owner: `packages/backend/vitest.config.ts` and every `package.json` (ci, FESA-22), `prompts.ts` (persona). In `_generated/api.d.ts` each thread adds only the lines for its own new modules, sorted.

## 9. First schema PR (planned, not started)

All additive. Nothing reads or writes the new shapes yet.

1. `membership/validators.ts`: add `brand` and `personal` to `workspaceKindValidator`; new `requestableWorkspaceKindValidator` (`company`, `brand`, `personal`).
2. `membership/tables.ts`: optional `workspaces.updatedAt` (for rename); optional `accessRequests.workspaceKind`.
3. `workspaceModules/tables.ts`: the module key list and a `moduleKeyValidator` for all four keys; optional `agents` and `integrations` on the table. `moduleNameValidator` stays as it is until the modules thread moves its callers.
4. `modulePreferences/tables.ts`: optional `agents` and `integrations` on the table.
5. `guests/tables.ts` and `guests/validators.ts` from the email-guests patch, unchanged, spread into `schema.ts`.
6. `adminRead/tables.ts`, spread into `schema.ts`: `adminReadAnnouncements` (`workspaceId`, `announcedAt`, `announcedBy`; index `by_workspaceId`) and `adminReadNotices` (`workspaceId`, `userId`, `acknowledgedAt`; index `by_workspaceId_and_userId`).
7. `sharing/tables.ts`: `threadParticipants` (`threadId`, `workspaceId`, `userId`, `active`, `addedBy`, `addedAt`, `removedAt?`, `removedBy?`; one row per chat and person, reactivated on re-add like `teamMembers`; indexes `by_threadId_and_userId` and `by_userId_and_workspaceId_and_active_and_addedAt` for the paginated "Shared with me" list and seat-end cleanup).
8. `_generated/api.d.ts`: the lines for the three new modules.

Held until an item thread starts the slice that needs it: staged thread indexes for the team list (`teamId`, `updatedAt`) and the admin's list of one member's chats (`workspaceId`, `userId`, `updatedAt`); `threadGuestEvents`; enabling the already staged `by_workspace_audience_updated_at`.

Verify with the CI steps in `.github/workflows/ci.yml` and gitleaks.

## 10. Not verified

- The apps/v2 inventory and the docs extraction were still running when the stop order came, so the apps/v2 rows in section 8 come from the item threads' own claims, not from my read.
- Whether convex-test lets a staged index be queried.
- No review by a second model has happened.
