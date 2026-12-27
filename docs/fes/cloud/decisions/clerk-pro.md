# Clerk Pro: staying signed in, and a second factor

**For David to decide, because it costs money. My pick is option 2: move to Pro before companies outside our team join the beta.** Pro is $25 a month, or $20 a month billed yearly.

| | Free plan | Pro |
|---|---|---|
| Staying signed in | Everyone is signed out after 7 days, however active they are | We choose. I would sign people out after 30 days without use, as Linear does |
| Second factor, such as an authenticator app | Not available | Available. Our sign-in screens already accept the codes |
| Passkeys | Not available | Available, but we would have to build the buttons |
| "Secured by Clerk" badge in the account window | Shown | Can be removed |
| Password rules | At least 15 characters, and we can't change it | We choose |
| Company sign-in | Not available | One company included, then $75 a month each |

## Options

1. **Stay on the free plan.** It costs nothing. Everyone signs in again at least once a week, with a password of at least 15 characters.
2. **Pro before outside companies join (pick).** The weekly sign-out affects every user, so it is worth fixing before more people arrive.
3. **Pro when a customer asks** for a second factor or company sign-in.

## Check first

Which plan production is on. The Clerk dashboard shows it. Clerk's own sign-in page, accounts.ai.fes.directory, has a "Secured by Clerk" badge, which points to the free plan but doesn't prove it. If we already pay for Pro, only the settings are left to change.

Prices and limits: [Clerk pricing](https://clerk.com/pricing) and [session options](https://clerk.com/docs/guides/secure/session-options), read Dec 27, 2026. Linear's 30 days: [Linear security and access](https://linear.app/docs/security-and-access).
