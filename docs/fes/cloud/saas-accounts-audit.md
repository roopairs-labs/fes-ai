# Accounts audit: FES AI next to standard SaaS

Checked Dec 27, 2026, on `fes/cloud-integration` at 1f2c304. Later that day the page was brought up to date with what had merged by 2031f33f.

The rule from David: accounts, sign-in, invites, roles, permissions, settings and configuration work the way standard SaaS products do. If a design would surprise someone who uses Slack, Linear or Notion, we don't build it.

**How this was checked.** The signed-out screens were opened on https://ai.fes.directory without creating an account. Everything behind sign-in was read from code, not tried. "Clerk's window" means the account window Clerk provides, opened from Settings > Account > Manage.

Web paths below start at `apps/v2/`. Backend paths start at `packages/backend/convex/`.

## What people expect, and what we do

| Area | What people expect | What we do today | Fix |
|---|---|---|---|
| **Sign-up** | Google or email, the password rule up front, their name, links to terms and privacy | Name, email, password and a 6-digit code. The form says how long a password must be, and /sign-up opens it. It links to no terms. `components/auth/sign-up-panel.tsx`, `lib/site.ts` | Terms: [decision](decisions/terms-and-privacy.md) |
| **Sign-in** | Google or a password, an emailed code as the way out, an address they can bookmark | A password, plus an emailed code on a new device. /sign-in and /login open the form. Clerk would let people sign in with a code alone, but the form doesn't offer it. The Google button is built and stays hidden because Google is off in Clerk. `components/auth/sign-in-panel.tsx`, `components/auth/auth-strategies.ts` | "Email me a code" is in progress. Google: [decision](decisions/google-sign-in.md) |
| **Password reset** | An emailed code, a way to get another one, the rule up front | All of that since fes-ai#167. The code is checked once, a refused password can be changed and tried again, and other devices are signed out. Someone whose password is in a known leak is told how to reset it. `components/auth/sign-in-panel.tsx` | Nothing left |
| **Email change** | Change it in settings, confirm with a code, see it everywhere | Clerk's window does this, and our copy follows through its webhook. So do the Team list, a waiting beta request and our staff's list of workspaces, and the old address is free for someone else. `membership/access.ts`, `membership/guard.ts`, `membership/admin.ts` | Nothing left |
| **Sessions** | Stay signed in for weeks, see their devices, sign any of them out | Clerk's window lists devices, behind the row "Sign-in & security". Clerk's free plan signs everyone out after 7 days, and production may be on that plan. `components/settings/account-section.tsx` | Longer sessions: [decision](decisions/clerk-pro.md) |
| **Invites** | An email with one button, and a pending row with resend and cancel | Invited people are in the Team list since fes-ai#222. Each row says where the invite stands, and an admin can change its role, copy the link or cancel it. The email is built but switched off, so the admin sends the link. Resend shows once the email is on. Someone who signs in without the link is offered their invite. Approving a beta request sends the same invite, and our staff can resend or cancel it until the person joins. `membership/invites.ts`, `membership/approvals.ts`, `components/team/invited-list.tsx`, `components/team/invite-offer.tsx` | Switch the email on: [settings](invite-email-settings.md) |
| **Members and roles** | Current names, and what each role can do | One list with owner, admin and member. Names are the ones people use now, and someone who never gave one shows as the first part of their email. The role picker says in one line what each role can do. `membership/members.ts`, `components/team/members-list.tsx`, `components/team/role-picker.tsx` | Who may do what can stay, apart from Requests: [decision](decisions/who-can-do-what.md) |
| **Removing people** | Access ends at once, and the person isn't treated as a stranger | Access ends at once. The person then sees the beta request form, as if they were new. Someone who was refused once, then invited, then removed sees "Request not approved" instead. `membership/members.ts`, `components/team/access-gate.tsx` | A screen that says which workspace they lost, and who to ask, is in progress. It is meant to come before that refusal, so it covers that case too. Their chats: [decision](decisions/leaving-and-deletion.md) |
| **Ownership transfer** | An owner hands over, then leaves | The Team page has the buttons. Someone alone in a workspace can't leave it or close it, so they can't join another one either. `membership/members.ts`, `membership/guard.ts` | Leaving when alone, and belonging to several workspaces: [decision](decisions/several-workspaces.md). Closing a workspace: [decision](decisions/leaving-and-deletion.md) |
| **Workspace settings** | A page with the name, members and plan, for owners and admins | None. The server lets owners and admins change the name, but no page does. `membership/workspaceSettings.ts`, `lib/settings-sections.ts` | In progress: [settings layout](#settings-layout) |
| **Personal settings** | Name, photo, appearance, notifications, security | Name, photo, appearance and chat options, spread over General, Personalization and Account. Someone without a workspace can open Clerk's window and sign out from the request screen. `components/settings/account-section.tsx`, `components/team/account-line.tsx` | In progress: [settings layout](#settings-layout) |
| **Notifications** | An email when something needs them, and a page to turn emails off | None from us. Clerk sends the sign-in codes and, by its docs, a notice about a new device. People who ask for access are told to check back. `email.ts`, `components/team/access-gate.tsx` | Approving someone emails them once invite emails are on. The rest: [decision](decisions/notifications.md) |
| **Billing** | One plan per workspace, managed by its owners | Plans belong to a person. Billing is off in production, and the pricing pages offer paid plans only while it is on. `autumn.ts`, `lib/public-offer.ts` | Move the plan to the workspace before billing goes on |
| **Deleting an account** | A clear warning, owners hand over first, the seat is freed | Clerk's window offers it. The person's seat ends, the same as when an admin removes them, and nothing they made is erased. If they were the only owner, nobody takes over automatically, and our staff can appoint a new owner with a command. Accounts deleted before fes-ai#168 keep their seat until an owner removes it. `membership/accountEvents.ts`, `membership/members.ts` | The one-time cleanup of those older seats waits for David in fes-ai#186. Chats and sole owners: [decision](decisions/leaving-and-deletion.md) |

## Settings layout

The settings menu gets two groups, **Personal** and **Workspace**, as in Linear. Linear shows everyone their own settings, and its workspace pages only to admins and owners ([Linear: workspaces](https://linear.app/docs/workspaces)).

| Group | Page | What is on it | Who sees it | Change from today |
|---|---|---|---|---|
| **Personal** | Preferences, /settings | Theme, colors, units, sidebar tabs, chat options, your instructions, home suggestions, and Reset personalization | Everyone | General and Personalization become one page. /settings/personalization redirects here |
| | Account, /settings/account | Photo, name, email, sign-in and security, log out | Everyone | Moves up to second |
| | Memory, /settings/memory | What FES AI remembers about you | Everyone, when memory is on | None |
| | Models, /settings/models | The models in your quick picker, and your own key | Everyone | None |
| | Usage, /settings/usage | Your own use, and how many free messages your team has left | Everyone | None |
| | Billing and Extra usage | Your plan | Everyone, when billing is on | None yet. A plan belongs to one person today. When it belongs to the workspace, both pages move there |
| **Workspace** | General, /settings/workspace | The workspace's name, which can be edited | Owners and admins | New |
| | Members, /settings/members | Today's Team page: people, roles, what each person can use, invites, leaving and handing over | Everyone in the workspace. Only owners and admins can change other people | Moves here. /team redirects |
| **FES AI staff** | Access requests, /settings/access-requests | Beta requests waiting for a decision, and approved people who haven't joined | Our own staff | Moves off the Team page, because it isn't about one customer's workspace |

"Everyone" means everyone with a place in a workspace. People without one still get the request form.

**Around the pages**

- **Team leaves the main sidebar.** The account menu gets "Invite people" for owners and admins, which opens Members.
- **On a phone, More keeps an entry for Members.** The account menu there is only on History, and the Members chip would start off screen.
- **The phone's pages stay a row of chips,** Personal first. Chips have no group names, so Workspace > General reads "Workspace" there.
- **A page that isn't in someone's menu opens Preferences instead.** Today a hidden page such as Billing still opens from its address.
- **Integrations and Connectors leave Settings** when they become one page at /integrations. Until then they stay under Personal, because each person connects their own accounts. Skills are personal too. When they move, their old addresses redirect. Redirects don't run for buttons inside the app, so the ones that open these two pages change too (`orders-view.tsx`, `integrations-view.tsx`).

**What is missing**

- **Changing the workspace name.** The server can do it since fes-ai#50. Every screen reads the name live, so only the page is left to build.
- **Words that stop being true:** "Team stays put" (`sidebar-modules-card.tsx`, `module-setup-offer.tsx`) and "Check Team" (`member-access-saves.ts`).
- **Plan and usage for the whole workspace.** Only the free messages are shared so far (fes-ai#196). The plan and the rest of Usage are still personal.
- **Closing a workspace:** [decision](decisions/leaving-and-deletion.md).
- **Notifications:** [decision](decisions/notifications.md). There is no page until there is something to switch off.

**Order of work**

1. Done: the account menu loads without waiting for a plan (fes-ai#51). On a computer it is the only menu with a Settings entry, so Team would have been out of reach without it.
2. Done: invited people are in the Team list, where a link can be copied again (fes-ai#222). Before that a new link was shown once, and leaving Settings for a chat would have lost it.
3. Then the two groups, the new names, the redirects and the words above.
4. General can follow, now that the rename function is there.

## Where Clerk already does the job

Clerk looks after the person: sign-in, email, password and devices. Workspaces, roles and access stay in Convex. Clerk's own pricing page describes that split, with its Organizations added only for customers who need company sign-in.

| Clerk feature | Do we use it? | Recommendation | Cost |
|---|---|---|---|
| Account window: email, password, devices, deletion | Yes | Keep it instead of building our own | Free |
| Emailed sign-in codes | Switched on, not offered | Offer them | Free |
| Code by email on a new device | Yes. Clerk turns it on by default for apps as new as ours, and our form handles it | Keep | Free |
| Google sign-in | Button built, switched off | Turn it on once terms and privacy are linked | Free for up to 3 providers |
| Invitations: a one-time ticket that proves the address | In progress. It joins our own emailed invite, for people who don't have an account yet | Keep the invite itself with us, so the row can show sent, failed and expired. Clerk allows 100 of its invitations an hour | Free |
| Waitlist | No, we have a request form | Keep ours. It also puts the person in the right workspace | Free |
| Recording that someone accepted the terms | No | Use it once the pages are linked. Clerk then refuses sign-ups that don't accept, so our form has to send it first. The same setting covers Clerk's own sign-up page | No charge listed |
| Clerk's own sign-in, sign-up and account pages | Live at accounts.ai.fes.directory. Nothing in our app links to them | Leave them on. People without a workspace don't depend on them, because the request screen opens Clerk's window | Free |
| Webhooks | Yes, when a user is created, changed or deleted | Keep | Free |
| Custom claims and metadata | Only for the admin console's role | Keep workspace roles out of the token | Free |
| Organizations | No | Stay with our workspaces. With Clerk's default setting, everyone must pick an organization before they count as signed in, and our sign-in screens have no step for that | Free for 100 active organizations of up to 20 people |
| Custom roles, joining by company email domain | No | Not now. Three roles are enough | $100 a month add-on |
| Second factor and passkeys | No. Our sign-in already accepts second-factor codes | Turn on the second factor with Pro | Pro, $25 a month |
| Our own password rules | No. The minimum is 15 characters | Keep 15 until we are on Pro, then decide | Pro |
| Company sign-in (SAML, OIDC) | No | When a customer asks | Pro includes one, then $75 a month each |
| Signing in as a user, for support | No | Not now. Support access needs a record first | 5 a month free |

Sources, all read Dec 27, 2026: Clerk's [pricing](https://clerk.com/pricing), [session options](https://clerk.com/docs/guides/secure/session-options), [password rules](https://clerk.com/docs/guides/secure/password-protection-and-rules), [session tasks](https://clerk.com/docs/guides/configure/session-tasks), [invitations](https://clerk.com/docs/guides/users/inviting), [terms acceptance](https://clerk.com/docs/guides/secure/legal-compliance), [hosted pages](https://clerk.com/docs/guides/account-portal/overview), [impersonation](https://clerk.com/docs/guides/users/impersonation) and [account window](https://clerk.com/docs/nextjs/reference/components/user/user-profile). The sign-in options come from the settings the live page loads for every visitor. We are on `@clerk/nextjs` 7.5.18, and its types already include emailed codes, names at sign-up and terms acceptance.

## Not checked

- Any signed-in screen on the live site, including Clerk's window.
- The Clerk dashboard: the plan, the session length and the token settings.
- The second try on the reset form, against real Clerk. That line comes from our code and Clerk's docs.
