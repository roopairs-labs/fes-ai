# Can one person be in several workspaces?

**For David to decide: one question, with a pick.** Nothing here is built. Until you answer, each person stays in one workspace at a time.

**Pick: yes, the way Slack, Linear and Notion do it.** People sign in once and switch between their workspaces from a menu. This has to wait until each chat belongs to a workspace. One small part can go first: letting someone who is alone in their workspace leave it.

| Option | For | Against |
|---|---|---|
| **Several, once chats belong to a workspace** (pick) | It works the way people know. Someone who works with two companies signs in once | The most work, and it waits for question 1 in [leaving-and-deletion.md](leaving-and-deletion.md) |
| Several, before that | Sooner | The same chats show in every workspace, and a service request made from a chat goes to whichever company is open |
| One at a time, for good | Only the small part to build | Working with two companies takes two email addresses and two accounts |

## What people expect

- **One email address is enough.** All three let it join several workspaces, and each has a menu to switch between them.
- **Workspaces are separate.** In Linear, each one has its own members and its own billing plan.
- **Leaving one doesn't touch the others.** In Slack, you leave each one separately.
- **You can get rid of your own.** Slack lets the primary owner delete a workspace, and Linear lets an owner or admin do it.

## What one at a time gets in the way of

- **Someone alone in their workspace can't join another team.** The invite tells them to leave their own workspace first. The Team page doesn't let them, because there is nobody to hand it to.
- **Everyone else has to leave one team to join another.** They lose its orders and requests, and need a new invite to come back.
- **Our staff can't get around it.** Approving someone into a second workspace is refused too.

## What it takes

1. **Let someone who is alone leave, after a warning.** This erases nothing, so it doesn't wait for your answer. It is next to be built.
2. **Give each chat a workspace.** Orders and service requests already have one. Chats wait for question 1, and for the notice that admins can read workspace chats (`docs/fes/workspaces-sharing-onboarding.md`, section 6).
3. **Put the open workspace in the page address,** as Slack and Linear do, and name it in every call to the server. The server checks the person's seat in that workspace each time, so two tabs can show two companies. 34 server functions work on "your workspace", and 16 of them already take its id. The server doesn't store a current workspace.
4. **Add the menu, and let people accept a second invite.**

Connections, AI keys and paid plans stay with the person and work in all their workspaces. Moving them to the company is planned separately ([data-model-gaps.md](../data-model-gaps.md), gaps 2 to 4).

## The rules that come with it

- **An empty workspace stays stored.** When the last person leaves, nobody can open it, and the invites they sent stop working. Its orders and requests stay in it. Their chats and connections go with them, as they do today. If they want it back, they ask for access, and our staff let them in and make them the owner again. Erasing empty workspaces after 30 days would be part of the cleanup job in [leaving-and-deletion.md](leaving-and-deletion.md), which waits for your approval.
- **Once chats belong to a workspace, they stay in it when someone leaves.** By then, people should be able to join a second workspace without leaving their own.
- **During the beta, a second workspace needs our approval,** the same as a first one. "Create a workspace" opens the request form, and our staff decide. Today the server refuses a request from someone who already has a workspace. Joining by invite needs no approval, as today.

Sources, read Dec 27, 2026: Slack on [joining](https://slack.com/help/articles/212675257-Join-a-Slack-workspace), [switching](https://slack.com/help/articles/1500002200741-Switch-between-workspaces), [leaving](https://slack.com/help/articles/203953146-Leave-a-Slack-workspace), [deleting a workspace](https://slack.com/help/articles/204067366-Delete-a-Slack-workspace) and [its address](https://slack.com/help/articles/221769328-Locate-your-Slack-URL-or-ID). Linear on [workspaces](https://linear.app/docs/workspaces) and [members](https://linear.app/docs/members-roles). Notion on [workspaces](https://www.notion.com/help/create-delete-and-switch-workspaces).
