# When Clerk's webhook misses someone

Status: picked, not built. Written Dec 27, 2026 (F48, sessions and the user mirror). The pick changed after review the same day.

## The problem

Accepting an invite, asking for access and registering Platinum interest all need the person's verified email, and approving a request for access checks it again. We only learn it from Clerk's webhook. If that message never arrives, the person is refused every time. On an invite they see "We're confirming your email, try again in a moment."

It happens when:

- the account is older than our webhook endpoint, because a new endpoint isn't sent past events
- our endpoint fails for longer than the retries last: 7 retries over about 28 hours ([Svix](https://docs.svix.com/retries), which delivers Clerk's webhooks)
- the signing secret on our side is wrong for that long

Today someone has to replay the message in Clerk's dashboard, which works for 30 days, or 7 for a deletion. A change to the person's Clerk profile sends a new message too, but they can't open their profile in our app until they're let in.

Clerk says not to build sign-up on this: "if you are onboarding a new user, you can't rely on the webhook delivery as part of that flow" ([webhooks overview](https://clerk.com/docs/guides/development/webhooks/overview)).

## A deletion that never arrived

The person keeps their seat. If they were the only owner, they still count as one, so `appointOwner` refuses to name another. After those 7 days, give our backend the message by hand:

```
npx convex run --deployment <name> membership/clerkEvents:apply '{"messageId": "by-hand-<user id>", "event": {"type": "user.deleted", "subject": "<user id>", "eventAt": <when it was deleted, in milliseconds>}}'
```

If you don't know when it was deleted, use the current time. That also withdraws invites sent to any of their addresses after the deletion.

`<name>` is production's full name from the Convex dashboard, such as `joyful-capybara-123`, with nothing in front of it. In a checkout whose local Convex database was set up without a Convex account, `--prod`, `--deployment prod` and `--deployment prod:joyful-capybara-123` all quietly run against the local one.

Check in Clerk's dashboard first that the account is gone. A deletion is final here, so doing this to someone who still has an account locks them out.

## Options

| Option | What it takes | Who it helps | Downside |
| --- | --- | --- | --- |
| A. Leave it | Nothing | People whose problem someone notices and replays | Everyone else stays stuck |
| B. Clerk puts the email in the session token | Two claims in Clerk's dashboard, and changes to `confirmedEmailFor` and what calls it | People we have no record of, when they accept an invite or register Platinum interest. Not requests for access: approval runs in our admin's session, without the person's token | A second source we trust for who owns an address |
| C. Our web server asks Clerk and tells Convex | A server route, and a new secret shared by Vercel and Convex | Everyone, with the address as it is now | A new secret to look after, and the most code |
| D. One import of all accounts | A script someone runs on their own machine with Clerk's secret key | Accounts older than the endpoint | Doesn't help with later failures |
| E. Our web server gets Clerk to send a new message | A server route that makes a harmless change to the person's Clerk account when they're refused | Everyone, approvals included | Does nothing while our endpoint is down or its secret is wrong. Once that's fixed, the person's next try works |

## Pick: E

The webhook stays the only place we learn who owns an address, so rule R9 in `docs/fes/convex-standard.md` stays as it is. E needs no new secret and no change in Clerk's dashboard, because the web app already has Clerk's key.

**Try this first.** Clerk sends `user.updated` "when user information is updated via Clerk components, the Clerk Dashboard, or Backend API" ([syncing guide](https://clerk.com/docs/guides/development/webhooks/syncing)). It doesn't say whether a change to metadata alone counts. On a development instance, change a test user's private metadata and look for a new message in the webhook's log. If there is none, pick C.

**To build:**

1. A route for signed-in people that writes the current time into their own private metadata. It skips accounts changed in the last minute, so nobody can use it to flood Clerk or us.
2. The screens call it once when the answer is `EMAIL_NOT_CONFIRMED`, and try again when the message has arrived.

## Why not B

B was the first pick. Review found three problems with it:

- **The claim may not mean the primary address.** Clerk describes `email_verified` as "Whether the user has a verified email address" ([shortcodes](https://clerk.com/docs/guides/sessions/jwt-templates)). `docs/fes/beta-core-sources.md` had already found that this doesn't prove the primary address.
- **Adding the claims changes the live app before any new code does.** `confirmedEmailFor` refuses when the token's address differs from the saved one. Someone whose saved address is out of date can ask for access today, and couldn't after that.
- **It's easy to break sign-in.** The claims box already holds `aud`, which Convex sign-in depends on, and may hold `role`, which our admin console reads. Pasting new claims over them could keep everyone out.
