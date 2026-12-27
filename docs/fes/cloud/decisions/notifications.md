# Notifications

**For David to decide. My pick is option 1: four emails, and a settings page to turn two of them off.**

While billing is off, FES AI itself emails nobody, and people who ask for access are told to check back. Clerk sends the sign-in codes and, by its docs, a notice when someone signs in from a new device.

| Email | Who gets it | Can they turn it off? |
|---|---|---|
| You're invited to a workspace | The invited person | No |
| Your beta request was approved, or not | The person who asked | No |
| Someone shared a chat with you | The person it was shared with | Yes |
| Your service request changed | The person who made it | Yes |

## Options

1. **These four emails, and Settings > Notifications with two switches (pick).**
2. **The same, plus a notification list inside the app.** Slack, Linear and Notion have one. It is more to build, and it only helps people who already have the app open. It can come later.
3. **Only the first two.** People then have to check the app to learn that a chat was shared or a request moved.

## What it takes

- **Invites and approvals** are already part of the invite work, including the list of production email settings. The email for a refused request isn't in that work yet. It is one more template.
- **The service request email** could be built now, because owners and admins can already change a member's request.
- **The shared chat email** waits until a chat can be shared with a named person.
- The last two also need a place to store the switches, and the settings page.

Source, read Dec 27, 2026: [Clerk: notices about a new device](https://clerk.com/docs/guides/secure/best-practices/unauthorized-sign-in).
