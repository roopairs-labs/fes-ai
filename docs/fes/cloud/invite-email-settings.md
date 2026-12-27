# Invite emails: what turns them on

Workspace invites can be emailed, and so can the ones people get when our staff approve their request for access. Production sends none until every setting below is in place. Until then an invite still works, and its link is copied and passed on by hand.

This lists names and places only, never values. Turning it on needs access to the Resend account and to Convex production.

## First, check the Members page

Open Settings > Members on the live site as an owner or admin. Go on once people who were invited are in the same list as everyone else. If they still have an "Open invites" section of their own, wait for the next release: that older page says "No email is sent" even when one is.

## In Resend

1. **Verify the sending domain**, or a subdomain just for this kind of email.
2. **Leave click tracking off for that domain.** It's off by default. Tracking rewrites every link to pass through a tracking address, so that address would see working invite links.
3. **Make a key with `sending_access`.** It can send email and nothing else.
4. **Keep the Resend team small.** Everyone on it can open a sent email and read it, working invite link included. A new person who opens that link isn't asked for a code, so someone else could make their account with it.
5. **Check the plan.** The free plan sends 100 emails a day for the whole account. We allow each workspace 100 invite emails in 24 hours, so one busy workspace could use all of it. Resend refuses the rest, and those invites are marked as not sent.

## On Convex production

| Setting | Value |
|---|---|
| `RESEND_API_KEY` | The key from step 3. Pipe it to `convex env set` through stdin |
| `RESEND_FROM_EMAIL` | A sender on the verified domain, written as `FES AI <name@domain>` |
| `SITE_URL` | Already set. The link and the logo in the email are built from it, so check that it's the public address |
| `FES_INVITE_EMAIL` | Exactly `on`. Set it last. Anything else means off |

There is nothing to set on Vercel or in Clerk, and no deploy is needed.

The key also lets the Platinum approval email go out (`platinum.ts`). It doesn't add new sign-ups to a mailing list: that also needs `RESEND_AUDIENCE_ID` and public mode.

## Trying it

Use a test workspace and one address you can read. Invite it and check three things: one email arrives, its button opens the invite, and the invite shows the full address.

If Members says the email wasn't sent, Resend refused it. The usual cause is a domain that isn't verified yet. Convex's log gives the reason, under "Invite email failed".

Don't keep trying one address. Refused emails count too, and after five in 24 hours that address gets no more from that workspace until a day has passed. Tries are at least a minute apart.

## Turning it off

Remove `FES_INVITE_EMAIL`. New invites are no longer emailed. Links that were already sent keep working.
