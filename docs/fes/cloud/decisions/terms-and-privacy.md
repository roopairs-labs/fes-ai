# Terms and privacy

**For David to decide. My pick is option 1: use FES Directory's pages, with a section added for FES AI.**

FES AI has no terms or privacy page, and sign-up mentions neither. FES Directory has both: [terms](https://fes.directory/terms) and [privacy](https://fes.directory/privacy), updated Dec 13, 2026, under Roopairs Technologies, Inc. They cover the directory. They don't mention FES AI, its chats, the files people upload, or the AI model providers that receive them.

| Option | Good | Bad |
|---|---|---|
| **1. One set of pages for both products (pick)** | One company, one place to keep up to date | The FES AI section has to be written and approved first |
| **2. Separate pages on ai.fes.directory** | Each product stands alone | Two sets to keep in step |
| **3. Wait until the beta opens to everyone** | No work now | People keep signing up without terms |

## What it takes

- **Google sign-in waits for these links,** because Google requires them from every public app: [Google sign-in](google-sign-in.md).
- **From you:** approval of the FES AI section. The crew can draft it from the code: what is stored, and which services receive it.
- **In FES AI:** two links in `apps/v2/lib/site.ts` and one line under the sign-up button. Clerk can record that each person accepted, but it then refuses sign-ups that don't. So the form has to send the acceptance before that setting goes on, for people who sign up with Google too.
- **On Clerk's own sign-up page:** it is live at accounts.ai.fes.directory, and a line on our form doesn't show there. The same setting adds the checkbox to it.

Sources, read Dec 27, 2026: [Clerk: legal compliance](https://clerk.com/docs/guides/secure/legal-compliance), [Clerk: hosted pages](https://clerk.com/docs/guides/account-portal/overview).
