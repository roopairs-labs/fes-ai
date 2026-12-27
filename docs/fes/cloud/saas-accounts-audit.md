# Accounts audit: FES AI next to standard SaaS

Checked Dec 27, 2026, on `fes/cloud-integration` at 1f2c304. The files it names are the same at 1040183.

The rule from David: accounts, sign-in, invites, roles, permissions, settings and configuration work the way standard SaaS products do. If a design would surprise someone who uses Slack, Linear or Notion, we don't build it.

**How this was checked.** The signed-out screens were opened on https://ai.fes.directory without creating an account. Everything behind sign-in was read from code, not tried. "Clerk's window" means the account window Clerk provides, opened from Settings > Account > Manage.

Web paths below start at `apps/v2/`. Backend paths start at `packages/backend/convex/`.

## What people expect, and what we do

| Area | What people expect | What we do today | Fix |
|---|---|---|---|
| **Sign-up** | Google or email, the password rule up front, their name, links to terms and privacy | Email, password and a 6-digit code. The form doesn't say that passwords need 15 characters, never asks for a name, and links to no terms. /sign-up is a 404. `components/auth/sign-up-panel.tsx`, `lib/site.ts` | The password rule is in progress in fes-ai#52. Ask for a name, which Clerk already accepts. Add /sign-up. Terms: [decision](decisions/terms-and-privacy.md) |
| **Sign-in** | Google or a password, an emailed code as the way out, an address they can bookmark | A password, plus an emailed code on a new device. Clerk would let people sign in with a code alone, but the form doesn't offer it. The Google button is built and stays hidden because Google is off in Clerk. /sign-in and /login are 404s. `components/auth/sign-in-panel.tsx`, `components/auth/auth-strategies.ts` | Offer "Email me a code". Add /sign-in. Google: [decision](decisions/google-sign-in.md) |
| **Password reset** | An emailed code, a way to get another one, the rule up front | The code and the new password are on one screen. The 15-character rule isn't shown, and another code means going back a step. If Clerk refuses the new password, a second try probably fails too, because the form checks the same code twice. Someone who signs in with a password from a known leak sees Clerk's message and no way on. `components/auth/sign-in-panel.tsx` | The password rule is in progress in fes-ai#52. Follow [Clerk's documented steps](https://clerk.com/docs/guides/development/custom-flows/authentication/forgot-password): check the code once, then set the password and sign out other devices. Add "Send a new code". Take a leaked password to the reset step |
| **Email change** | Change it in settings, confirm with a code, see it everywhere | Clerk's window does this, and our copy follows through its webhook. fes-ai#5 makes the Team list follow too. Two things still go by the old address. A waiting beta request disappears and can't be approved. A new hire who is given a teammate's old address can't join. `membership/access.ts`, `membership/guard.ts` | Find a waiting request by person, not address. Update the seat's address when the person changes theirs |
| **Sessions** | Stay signed in for weeks, see their devices, sign any of them out | Clerk's window lists devices, behind a row called "Email & password". Clerk's free plan signs everyone out after 7 days, and production may be on that plan. `components/settings/account-section.tsx` | Renaming the row is in progress. Longer sessions: [decision](decisions/clerk-pro.md) |
| **Invites** | An email with one button, and a pending row with resend and cancel | A link the admin copies and sends, and a list of open invites with Revoke. Expired ones drop off the list. `membership/invites.ts`, `components/team/team-parts.tsx` | In progress |
| **Members and roles** | Current names, and what each role can do | One table with owner, admin and member. Names are the ones saved when someone joined. People who join by invite show as the first part of their email, because nothing asks their name. One line above the table is the only explanation of the roles. `membership/members.ts`, `components/team/team-parts.tsx` | Use the person's current name, as fes-ai#5 does for the address. Add one line per role to the role picker. Who may do what can stay, apart from Requests: [decision](decisions/who-can-do-what.md) |
| **Removing people** | Access ends at once, and the person isn't treated as a stranger | Access ends at once. The person then sees the beta request form, as if they were new. `membership/members.ts`, `components/team/access-gate.tsx` | Say that their access to that workspace ended, and who to ask. Their chats: [decision](decisions/leaving-and-deletion.md) |
| **Ownership transfer** | An owner hands over, then leaves | The server allows it, and fes-ai#5 adds the buttons. Someone alone in a workspace can't leave it or close it, so they can't join another one either. `membership/members.ts`, `membership/guard.ts` | Merge fes-ai#5. Closing a workspace: [decision](decisions/leaving-and-deletion.md). Belonging to several workspaces needs its own note |
| **Workspace settings** | A page with the name, members and plan, for owners and admins | None. The name is typed when the workspace is approved, and nothing can change it. `membership/access.ts`, `lib/settings-sections.ts` | In progress: [settings layout](#settings-layout) |
| **Personal settings** | Name, photo, appearance, notifications, security | Name, photo, appearance and chat options, spread over General, Personalization and Account. Someone without a workspace can't reach any of it, not even their password. `components/settings/account-section.tsx`, `components/team/access-gate.tsx` | In progress: [settings layout](#settings-layout), and removing the arcade and its prize code box. Add an account link to the request screen |
| **Notifications** | An email when something needs them, and a page to turn emails off | None from us. Clerk sends the sign-in codes and, by its docs, a notice about a new device. People who ask for access are told to check back. `email.ts`, `components/team/access-gate.tsx` | Approvals go out with the invite emails. The rest: [decision](decisions/notifications.md) |
| **Billing** | One plan per workspace, managed by its owners | Plans belong to a person. Billing is off in production, yet /pricing and /about/pricing offer three paid plans and /platinum two more. `autumn.ts`, `components/pricing/pricing-page.tsx`, `components/platinum/platinum-tiers.tsx` | Removing Platinum and fixing the plan wording are in progress. Hide both pricing pages while billing is off. Move the plan to the workspace before billing goes on |
| **Deleting an account** | A clear warning, owners hand over first, the seat is freed | Clerk's window offers it. We mark the person as deleted, but they keep their seat in the Team list. If they were the only owner, nobody can take over. `membership/emailVerification.ts`, `membership/members.ts` | Ending the seat when Clerk reports a deletion is in progress. Do the same once for earlier deletions. Let our staff appoint an owner when a workspace has none. Chats and sole owners: [decision](decisions/leaving-and-deletion.md) |

## Settings layout

The settings menu gets two groups, **Personal** and **Workspace**, as in Linear. Linear shows everyone their own settings, and its workspace pages only to admins and owners ([Linear: workspaces](https://linear.app/docs/workspaces)).

| Group | Page | What is on it | Who sees it | Change from today |
|---|---|---|---|---|
| **Personal** | Preferences, /settings | Theme, colors, units, sidebar tabs, chat options, your instructions, home suggestions | Everyone | General and Personalization become one page. /settings/personalization redirects here |
| | Account, /settings/account | Photo, name, email, sign-in and security, log out | Everyone | Moves up to second |
| | Memory, /settings/memory | What FES AI remembers about you | Everyone, when memory is on | None |
| | Models, /settings/models | The models in your quick picker, and your own key | Everyone | None |
| | Usage, /settings/usage | Your own use | Everyone | None |
| | Billing and Extra usage | Your plan | Everyone, when billing is on | None yet. A plan belongs to one person today. When it belongs to the workspace, both pages move there |
| **Workspace** | General, /settings/workspace | The workspace's name, which can be edited | Owners and admins | New |
| | Members, /settings/members | Today's Team page: people, roles, what each person can use, invites, leaving and handing over | Everyone in the workspace. Only owners and admins can change other people | Moves here. /team redirects |
| **FES AI staff** | Access requests, /settings/access-requests | Beta requests waiting for a decision | Our own staff | Moves off the Team page, because it isn't about one customer's workspace |

**Around the pages**

- **Team leaves the main sidebar** and the phone's More menu. The account menu gets "Invite people" for owners and admins, which opens Members. Linear's workspace menu has the same shortcut.
- **On a phone** the pages stay a row of chips, Personal first. Chips have no group names, so Workspace > General reads "Workspace" there.
- **A page that isn't in someone's menu opens Preferences instead.** Today a hidden page such as Billing still opens from its address.
- **Integrations and Connectors leave Settings** when they become one page at /integrations. Until then they stay under Personal, because each person connects their own accounts. Skills are personal too.

**What is missing**

- **Changing the workspace name.** The server function is in review in fes-ai#50. Every screen reads the name live, so only the page is left to build.
- **One line per role** beside the role picker on Members.
- **Plan and usage for the whole workspace.** This arrives with the shared allowance. Until then Usage is personal.
- **Closing a workspace:** [decision](decisions/leaving-and-deletion.md).
- **Notifications:** [decision](decisions/notifications.md). There is no page until there is something to switch off.

**Order of work**

1. The account menu has to load first. On a computer it is the only menu with a Settings entry, and Team would be out of reach without it.
2. The open Team and invite PRs go next, because they change the same files.
3. Then the two groups, the new names and the redirects.
4. General follows once the rename function exists.

## Where Clerk already does the job

Clerk looks after the person: sign-in, email, password and devices. Workspaces, roles and access stay in Convex. Clerk's own pricing page describes that split, with its Organizations added only for customers who need company sign-in.

| Clerk feature | Do we use it? | Recommendation | Cost |
|---|---|---|---|
| Account window: email, password, devices, deletion | Yes | Keep it instead of building our own | Free |
| Emailed sign-in codes | Switched on, not offered | Offer them | Free |
| Code by email on a new device | Yes. Clerk turns it on by default for apps as new as ours, and our form handles it | Keep | Free |
| Google sign-in | Button built, switched off | Turn it on | Free for up to 3 providers |
| Invitations: a one-time ticket that proves the address | In progress. It joins our own emailed invite, for people who don't have an account yet | Keep the invite itself with us, so the row can show sent, failed and expired. Clerk allows 100 of its invitations an hour | Free |
| Waitlist | No, we have a request form | Keep ours. It also puts the person in the right workspace | Free |
| Recording that someone accepted the terms | No | Use it once the pages are linked. Clerk then refuses sign-ups that don't accept, so our form has to send it first. The same setting covers Clerk's own sign-up page | No charge listed |
| Clerk's own sign-in and sign-up pages | Live at accounts.ai.fes.directory. Nothing in our app links to them | Leave them on. Clerk uses the same address for the page that confirms an unknown device was signed out | Free |
| Webhooks | Yes, when a user is created, changed or deleted | Keep. Act on deletions, as above | Free |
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
