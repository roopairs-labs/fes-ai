# When someone leaves, is removed or deletes their account

**For David to decide: three questions, each with a pick.** Only the two parts named at the end are built.

| Question | Pick | Other options |
|---|---|---|
| **1. Who keeps the chats someone made in a workspace?** | The workspace. The person loses access to them. Chats made before people are told about this stay personal | They follow the person, as they do today, or the admin chooses each time |
| **2. What does Delete account do?** | The seat ends and connected apps are disconnected at once. Chats and files are erased after 30 days, and the person can change their mind until then | Erase everything at once, or keep everything |
| **3. What if they are the only owner?** | They hand over first. If nobody else is in the workspace, it closes with the account, after a clear warning | Close the workspace for everyone, or let them go and have our staff appoint an owner |

## Why these picks

- **The company keeps its own record** of equipment problems and requests when a person moves on. In Slack, a deactivated member's messages and files stay. In Notion, someone who is removed loses access to the workspace's content, private pages included.
- **Handing over first is Slack's rule.** A primary owner can't be deactivated until they pass the role on. Notion does the opposite: when the only admin deletes their account, a shared workspace is deleted for everyone in it. That is a lot to lose over one person's account.
- **30 days leaves room for a mistake.** Notion calls deletion permanent, but says its support may be able to restore content for 30 days.

## What happens today

- Every chat belongs to the person who made it. Someone who loses their seat can't open their chats until they join another workspace. Then all of them open again, including the ones from the old workspace. Nobody else can open them, except through a share link made earlier.
- Clerk's account window has a Delete account button. It deletes the sign-in at once and can't check whether the person is the only owner.
- Their seat then ends, the same as when an admin removes them. Nothing they made is erased: chats, files and connected apps stay stored, and share links keep working.
- If they were the only owner, nobody takes over automatically. The others carry on, and our staff can appoint a new owner with a command. No screen says that the owner is missing.
- Someone without a workspace can't open their account settings in FES AI, so nothing in our app lets them delete their account. Clerk's own account page, accounts.ai.fes.directory/user, should let them, but we don't link to it.

## What it takes

- **Question 1** is one of three open questions in `docs/fes/workspaces-sharing-onboarding.md` (section 10) that hold up workspace chats. Admin read also waits for the announcement in section 6.
- **Questions 2 and 3** need our own Delete account row, with Clerk's button switched off, and a daily cleanup job. The job erases data, so its PR stays open until you approve it. The sign-in itself has to last those 30 days too, because someone who signs up again counts as a new person.
- **Before billing is switched on,** deleting an account must also end the paid plan.

Two parts erase nothing, so they didn't wait for this: the seat ends when an account is deleted, and our staff can appoint an owner when a workspace has none. Both are in fes-ai#168.

What happens to share links after someone leaves is a separate note.

Sources, read Dec 27, 2026: [Slack: deactivate a member's account](https://slack.com/help/articles/204475027-Deactivate-a-members-account), [Notion: delete your account](https://www.notion.com/help/delete-your-account).
