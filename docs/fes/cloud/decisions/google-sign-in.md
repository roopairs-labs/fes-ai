# Google sign-in

**For David to decide. My pick is option 1: turn on Google as soon as our terms and privacy pages are linked.** The button is already built, and it appears by itself once Clerk has Google switched on.

Today people can only sign in with an email and a password of at least 15 characters. Slack, Linear and Notion all offer Google.

| Option | What people see | What it takes |
|---|---|---|
| **1. Google (pick)** | "Continue with Google" above the email field | A published Google sign-in client for ai.fes.directory and one Clerk setting. No code, no cost |
| **2. Google and Microsoft** | Both buttons | The same for Microsoft, plus a second button on the sign-in and sign-up screens |
| **3. Neither** | No change | Nothing |

## Why option 1

- It lets nobody new into the product. A person who signs in with Google still needs an invite or an approved beta request.
- Someone who already has a password account keeps it. Clerk links the two when the verified email matches.
- Microsoft can follow when a customer on Microsoft asks for it.

## What I need from you

A yes, and someone with access to Google Cloud and the Clerk dashboard. The crew can't change either.

1. **The links come first.** Google requires a home page, a privacy policy and terms from every public app. Links to FES Directory's pages are a start: [terms and privacy](terms-and-privacy.md). Google also says the policy should be on the home page's own domain, and doesn't say whether fes.directory counts for ai.fes.directory.
2. **Then publish the Google client.** Clerk asks for a published one on a live site. Google's limit of 100 people for unpublished apps doesn't apply to apps that only use Google to sign people in, as ours would.
3. **Our name and logo come last.** Google shows them on its screen only after it has checked us.

Sources, read Dec 27, 2026: [Clerk: Google](https://clerk.com/docs/guides/configure/auth-strategies/social-connections/google), [Google: publishing status](https://support.google.com/cloud/answer/15549945), [Google: app branding](https://support.google.com/cloud/answer/15549049).
