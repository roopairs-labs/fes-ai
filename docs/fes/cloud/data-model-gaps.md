# Data model gaps

Backlog item 50: what the product direction needs and the tables don't have yet. Written Dec 27, 2026 (UTC) against main at `79bf350` plus the shared schema PR, fes-ai#24. Owner: workspace-shapes (FESA-19).

**Short answer.** Workspaces, modules, chat sharing, guests and pooled free messages have their tables once fes-ai#24 is merged. The biggest gap is the audit log: today nothing records who changed a role, removed a person or switched a module off. The next is ownership: billing, AI keys and connections belong to one person, never to a company.

**Closing these leaves stored rows alone, with one exception:** seats of accounts that are already deleted (gap 11) need a one-time pass. Billing (gap 2) would become a second one if it is switched on before a workspace can be the customer. Older chats stay personal, as already decided.

**Pick: build the audit log next.** Nothing blocks it, it only adds a table, and changes made before it ships can never be filled in later.

## The gaps

Paths are under `packages/backend/convex/`. "Small" means optional fields or one new table.

| # | Gap | What the tables hold today | What closes it | Waits for | Owner |
|---|---|---|---|---|---|
| 1 | No record of who changed what in a workspace | `memberships` keeps the current role and a date. `workspaceModules` keeps only the last change. `invites` doesn't say who cancelled one | Small: one table, below | Nothing | FESA-19, with one call each from FESA-23 and FESA-29 |
| 2 | A company can't be the paying customer | The billing customer is a person (`autumn.ts`), and `usageCharges` has no workspace | Small: optional `usageCharges.workspaceId`, and the workspace as the customer | Has to ship before `AUTUMN_SECRET_KEY` is set in production | FESA-40 |
| 3 | A company can't have its own AI key | `userModelKeys` is one row per person and provider. The decided order is own key, then company, then credits, then free | Small: a `workspaceModelKeys` table that also says who added the key | Nothing | FESA-28 |
| 4 | A company can't have its own connections | `mcpServers` belongs to one person, so a connection leaves with them | A table for workspace connections | A decision: who may use one, and which actions need approval | FESA-43 |
| 5 | One person can use only one workspace | The tables allow several seats. `activateSeat` refuses the second, and nothing stores which workspace someone used last | One optional field for the last workspace. Most of the work is code: every call has to say which workspace it means | An options doc. The standing rule (work like Slack, Linear or Notion) points to yes | FESA-23 |
| 6 | Chats don't belong to a workspace | `threads.workspaceId` exists and nothing writes it. Team and workspace sharing and admin read all need it | No schema change | Decisions 1 and 2 in `docs/fes/workspaces-sharing-onboarding.md`, section 10 | FESA-33 |
| 7 | No company-wide module setting | An admin switches Orders or Requests off one member at a time, and a new member starts with everything on | Small: one row per workspace with its defaults | An options doc (decision 5 in the same section) | FESA-29 |
| 8 | No usage history an admin could look at | Free counts are kept a week and settled charges 30 days. Messages hold cost and tokens but no workspace | Small: one total per workspace, person and day | A decision that admins should see it | FESA-40 |
| 9 | A workspace can't be renamed or closed | No function does either. fes-ai#24 adds the date field a rename needs | Rename: code only. Closing: an optional `closedAt` that every seat lookup respects | Closing: a decision on what happens to its data | FESA-23 |
| 10 | Order history names people by display name | `purchaseOrders.history[].by` is text, so two people with the same name look like one | Small: an optional `byUserId` on new entries | Nothing | FESA-32 |
| 11 | A deleted account keeps its seat | `clerkUsers.deleted` is set, and the `memberships` row stays active | Code only: end the seat when the account is deleted | In progress | FESA-54, FESA-23 |

Coming with slices that are already planned: a record of guest visits (FESA-37), and search that covers chats other people shared with you (both search indexes only look at your own).

## The audit log

One new table, `workspaceEvents`:

| Field | Meaning |
|---|---|
| `workspaceId`, `at` | which workspace, and when |
| `actorUserId`, `actorName` | who did it. The name is a copy, so the line still reads right after they leave |
| `kind` | joined, left, removed, role changed, invite sent, invite cancelled, module switched, workspace renamed |
| `targetUserId`, `targetName` | who it was done to, when there is someone |
| `from`, `to` | the old and new role, switch or name |

- One index: `by_workspaceId_and_at`, for a newest-first list in pages.
- One helper writes the row, in the same mutation as the change, so neither can happen without the other.
- Owners and admins of that workspace can read it. Nobody can edit it.
- It never holds chat text. Admin reads of private chats keep their own table, `adminReadAudit`.
- It starts empty on the day it ships.

## What would rewrite rows

Described only. None of these is built, and each would need HOLD FOR DAVID in its PR title.

- **Who acted in older orders.** The first entry can be matched to `requestedBy` and the approval to `buyerId`. The rest is only a name, so a fill would be a guess. My pick is to leave old entries alone and show the name.
- **Seats of accounts deleted before gap 11 ships.** One pass over `clerkUsers` rows marked deleted, in batches, ending each active seat the same way `members.remove` does. It has to skip a workspace's last owner and list those for a person to decide.
- **Moving billing from people to workspaces.** Only needed if billing is switched on before gap 2 is closed. It would mean moving balances in Autumn too.
- **Module switches as rows instead of columns.** Each new module now adds one optional field to two tables. That is fine for the four we have, so I would leave it.
- **Deleting a closed workspace's data.** Orders, requests, chats and files would go in batches, after a waiting period.

## Not counted as gaps

No decision asks for these yet, so nothing is proposed:

- Saved sites and equipment. Orders and requests store the address, site and ZIP as typed text.
- Sharing an agent with a workspace. Agents belong to one person.
- How long a workspace keeps its chats.
