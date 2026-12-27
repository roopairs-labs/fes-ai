# When Clerk's webhook misses someone

Status: open, for David. Written 27 Dec 2026 (F48, sessions and the user mirror).

## The problem

Accepting an invite, asking for access and registering Platinum interest all need the person's verified email. We only learn it from Clerk's webhook. If that message never arrives, the person sees "We're confirming your email, try again in a moment." on every try. Today they get in only if someone replays the message in Clerk's dashboard, which works for 30 days, or if they change something in their Clerk profile, which sends a new one.

It happens when:

- the account is older than our webhook endpoint, because a new endpoint isn't sent past events
- our endpoint fails for longer than the retries last: 7 retries over about 28 hours ([Svix](https://docs.svix.com/retries), which delivers Clerk's webhooks)
- the signing secret on our side is wrong for that long

Clerk says not to build sign-up on this: "if you are onboarding a new user, you can't rely on the webhook delivery as part of that flow" ([webhooks overview](https://clerk.com/docs/guides/development/webhooks/overview)).

## Options

| Option | What it takes | Who it helps | Downside |
| --- | --- | --- | --- |
| A. Leave it | Nothing | People whose problem someone notices and replays | Everyone else stays stuck |
| B. Clerk puts the email in the session token | Two claims added in Clerk's dashboard, and a small change in `confirmedEmailFor` | Everyone, within a minute of signing in | A second source we trust for who owns an address. It can be up to 60 seconds old |
| C. Our web server asks Clerk's API | A server route, and a new secret shared by Vercel and Convex | Everyone, with the address as it is now | A new secret to look after, and the most code |
| D. One import of all accounts | A script someone runs on their own machine with Clerk's secret key | Accounts older than the endpoint | Doesn't help with later failures |

## Pick: B

Clerk recommends it for data about the signed-in person ([syncing guide](https://clerk.com/docs/guides/development/webhooks/syncing)). Clerk signs the claims, and we need no new secret.

The webhook stays in charge. The token's address would count only when we have nothing from the webhook for that person and the token says the address is verified. Rule R9 in `docs/fes/convex-standard.md`, which never trusts an email in the token, would get this one exception.

**Check before building.** The claim is `{{user.email_verified}}`, documented as "Whether the user has a verified email address" ([shortcodes](https://clerk.com/docs/guides/sessions/jwt-templates)). That doesn't say it means the primary address. Try it on a development instance with an unverified primary address and a verified second one. If it comes out true, pick C.

## What we need from David

1. A yes to trusting a second source for who owns an address. That decides who can accept an invite, so it waits for him.
2. Two claims in Clerk's dashboard, under Sessions, Customize session token. If the app uses the `convex` JWT template instead, they go there.

   ```json
   {
     "email": "{{user.primary_email_address}}",
     "email_verified": "{{user.email_verified}}"
   }
   ```
