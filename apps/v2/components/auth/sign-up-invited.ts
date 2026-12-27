import type { useSignIn } from "@clerk/nextjs";

import type { AccountForm, InvitedAccount } from "@/lib/invited-account";
import { failureOf, isSignedInAlready } from "./bits";

type SignIn = Pick<ReturnType<typeof useSignIn>["signIn"], "status" | "ticket" | "password" | "finalize">;

export const EMAIL_TAKEN = "You already have an account with this email. Sign in below to join.";
const ACCOUNT_READY = "Your account is ready. Sign in below to join.";

/** Signs a new person up on an invite we emailed: our server makes the account,
 *  and a ticket signs them in to it without the 6-digit code. */
export async function signUpInvited(
  signIn: SignIn,
  {
    email,
    form,
    makeAccount,
    onCreated,
  }: {
    email: string;
    form: AccountForm;
    makeAccount: (form: AccountForm) => Promise<InvitedAccount>;
    onCreated?: (userId: string) => void;
  },
): Promise<"signed_in" | "signed_in_elsewhere" | "needs_code" | { problem: string }> {
  const enter = async () => signIn.status === "complete" && !(await signIn.finalize()).error;

  const account = await makeAccount(form);
  if (account && "refused" in account) return { problem: account.refused };
  if (account && "userId" in account) {
    onCreated?.(account.userId);
    if (account.ticket) {
      const { error } = await signIn.ticket({ ticket: account.ticket });
      if (!error && (await enter())) return "signed_in";
    }
  }

  /* No ticket or no answer doesn't mean no account: our server can finish after
     this page stopped waiting. The password they just typed opens it. */
  const { error } = await signIn.password({ identifier: email, password: form.password });
  if (isSignedInAlready(error)) return "signed_in_elsewhere";
  if (!failureOf(error)) return (await enter()) ? "signed_in" : { problem: ACCOUNT_READY };
  if (!account) return "needs_code";
  return { problem: "userId" in account ? ACCOUNT_READY : EMAIL_TAKEN };
}
