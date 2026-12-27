# Google sign-in

**For David to decide. My pick is option 1: turn on Google now.** The button is already built, and it appears by itself once Clerk has Google switched on.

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

- **Publish the Google client.** While it is in testing, only 100 people can use it.
- **Our name and logo come later.** Google shows only our domain on its screen until it has checked us, and that check wants a privacy policy linked from our home page. So this gets better once [terms and privacy](terms-and-privacy.md) is settled, but it doesn't have to wait.

Sources, read Dec 27, 2026: [Clerk: Google](https://clerk.com/docs/guides/configure/auth-strategies/social-connections/google), [Google: publishing status](https://support.google.com/cloud/answer/15549945), [Google: app branding](https://support.google.com/cloud/answer/15549049).
