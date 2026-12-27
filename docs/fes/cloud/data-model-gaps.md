# Data model gaps

Backlog item 50: what the product direction needs and the tables don't have yet. Written Dec 27, 2026 (UTC) against Release 7 (`e36c677`). Owner: workspace-shapes (FESA-19).

**Short answer.** Workspaces, modules, chat sharing, guests and pooled free messages have had their tables since Release 7. The biggest gap was that nothing records who changed a role or removed a person, and a module switch keeps only its last change. An audit log for that is built and in review (fes-ai#81). The next gap is ownership: billing, AI keys and connections belong to one person, never to a company.

**Closing these leaves stored rows alone, with one exception:** seats of accounts that are already deleted (gap 11) need a one-time pass. Billing (gap 2) would become a second one if it is switched on before a workspace can be the customer. Older chats stay personal, as already decided.

**Pick: order history next (gap 10).** Nothing blocks it and it is one optional field. Until it ships, entries for declined, shipped and delivered orders, and for requests cancelled before approval, can't be matched to a person once saved. Billing (gap 2) has no such rush while billing is off, but it has to come before anyone switches billing on.

## The gaps

Paths are under `packages/backend/convex/`. "Small" means optional fields or one new table.

| # | Gap | What the tables hold today | What closes it | Waits for | Owner |
|---|---|---|---|---|---|
| 1 | No record of who changed what in a workspace | `memberships` keeps the current role and a date. `workspaceModules` keeps only the last change. `invites` doesn't say who cancelled one | Small: one table, `workspaceEvents` | Built, in review as fes-ai#81. A page to read it needs a design | FESA-19. FESA-23 adds the invite lines |
| 2 | A company can't be the paying customer | The billing customer is a person (`autumn.ts`), and `usageCharges` has no workspace | Small: optional `usageCharges.workspaceId`, and the workspace as the customer | Has to ship before `AUTUMN_SECRET_KEY` is set in production | FESA-40 |
| 3 | A company can't have its own AI key | `userModelKeys` is one row per person and provider. The decided order is own key, then company, then credits, then free | Small: a `workspaceModelKeys` table that also says who added the key | Nothing | FESA-28 |
| 4 | A company can't have its own connections | `mcpServers` belongs to one person, so a connection leaves with them | A table for workspace connections | A decision: who may use one, and which actions need approval | FESA-43 |
| 5 | One person can use only one workspace | The tables allow several seats. `activateSeat` refuses the second, and nothing stores which workspace someone used last | One optional field for the last workspace, read by the one seat lookup. Having two workspaces open in two tabs takes more: each call has to say which one it means | An options doc. The standing rule (work like Slack, Linear or Notion) points to yes | FESA-23 |
| 6 | Chats don't belong to a workspace | `threads.workspaceId` exists and nothing writes it. Team and workspace sharing and admin read all need it | No new field. The chat lists need two new `threads` indexes, and the staged one switched on | Decisions 1 and 2 in `docs/fes/workspaces-sharing-onboarding.md`, section 10, and the admin read notice in section 6 | FESA-33 |
| 7 | No company-wide module setting | An admin switches Orders or Requests off one member at a time, and a new member starts with everything on | Small: one row per workspace with its defaults | An options doc (decision 5 in the same section) | FESA-29 |
| 8 | No usage history an admin could look at | Free counts are kept a week and settled charges 30 days. Messages hold cost and tokens but no workspace | Small: one total per workspace, person and day | A decision that admins should see it | FESA-40 |
| 9 | A workspace can't be renamed or closed | No function does either | Rename: code only, in fes-ai#50. Closing: an optional `closedAt` that every seat lookup respects | Closing: a decision on what happens to its data | FESA-55 renaming, FESA-23 closing |
| 10 | Order history names people by display name | `purchaseOrders.history[].by` is text, so two people with the same name look like one | Small: an optional user id on every new entry | Nothing | FESA-32 |
| 11 | Accounts deleted before fes-ai#168 keep their seat | `clerkUsers.deleted` is set, and the `memberships` row stays active. Since fes-ai#168 a seat ends with its account, and our staff can appoint an owner where none is left | Code only: one pass over the older seats, described below | A yes from David to run it | FESA-54 |

Already planned: a record of guest visits (FESA-37), and the links and delivery fields that emailed invites need (FESA-23). Not planned: search across chats other people shared with you. The sharing plan keeps chat search to your own chats.

## The audit log

Built in fes-ai#81: one row per change, written in the same transaction as the change. Section 7 of `workspaces-shapes.md` describes it once that is merged. Nobody can edit it, and it starts empty on the day it ships. Still missing:

- **A page to read it,** for the workspace's owners and admins. It needs a design.
- **Lines for renames and invites.** Renames get one after fes-ai#50, and invites with the invite work.

## What would rewrite rows

Described only, except the second one, which is built and waits for David's yes. Each needs HOLD FOR DAVID in its PR title.

- **Who acted in older orders.** Most entries can be matched: the request to `requestedBy`, the approval and whatever the buyer did next to `buyerId`, and an owner's fix to `reconciledBy`. Declined, shipped and delivered entries, and requests cancelled before approval, hold only a name, so filling those in would be a guess. My pick is to leave old entries alone and show the name.
- **Seats of accounts deleted before fes-ai#168.** One pass over `clerkUsers` rows marked deleted, in batches, ending each active seat the same way `members.remove` does: `endDeletedSeats` in `membership/accountEvents.ts`. If other people are left without an owner, the last owner's seat stays and the workspace is listed, so that our staff can appoint someone first.
- **Moving billing from people to workspaces.** Only needed if billing is switched on before gap 2 is closed. It would mean moving balances in Autumn too.
- **Module switches as rows instead of columns.** Each new module now adds one optional field to two tables. That is fine for the four we have, so I would leave it.
- **Deleting a closed workspace's data.** Orders, requests, chats and files would go in batches, after a waiting period.

## Not counted as gaps

No decision asks for these yet, so nothing is proposed:

- Saved sites and equipment. Orders and requests store the address, site and ZIP as typed text.
- Sharing an agent with a workspace. Agents belong to one person.
- How long a workspace keeps its chats.
