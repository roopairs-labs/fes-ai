export type AccountForm = { password: string; firstName?: string; lastName?: string };

/** What our server says when it's asked to make an invited person's account.
 *  Null when it can't: the 6-digit code still works. */
export type InvitedAccount =
  | { userId: string; ticket: string | null }
  /** The address has an account, maybe from an earlier try on this page. */
  | { taken: true }
  /** For the person to put right, in Clerk's words. */
  | { refused: string }
  | null;

const TIMEOUT_MS = 15_000;

/** Has our server make the account for an invite we emailed, see
 *  app/invite/account/route.ts. */
export async function makeInvitedAccount(token: string, form: AccountForm): Promise<InvitedAccount> {
  try {
    const response = await fetch("/invite/account", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token, ...form }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    return response.ok ? ((await response.json()) as InvitedAccount) : null;
  } catch {
    return null;
  }
}
