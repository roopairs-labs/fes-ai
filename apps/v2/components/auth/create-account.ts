import type { useSignUp } from "@clerk/nextjs";
import { isClerkAPIResponseError } from "@clerk/nextjs/errors";

type SignUp = ReturnType<typeof useSignUp>["signUp"];

/** What the person can put right on the form. */
const TYPED = ["password", "first_name", "last_name"];

function isAboutTheForm(error: Error): boolean {
  return (
    isClerkAPIResponseError(error) &&
    error.errors.some(({ meta }) => TYPED.includes(meta?.paramName ?? ""))
  );
}

/** Starts the account and answers with what Clerk refused, or null. A ticket
 *  finishes it in one go. Without one, or when Clerk won't take it, the
 *  sign-up is left waiting for a code.
 *
 *  Not signUp.password: that updates an attempt left at the code step, and
 *  keeps whatever this one doesn't mention, like the last name. */
export async function createAccount(
  signUp: Pick<SignUp, "create" | "status">,
  {
    emailAddress,
    ticket,
    ...form
  }: {
    emailAddress: string;
    ticket: string | null;
    password: string;
    firstName?: string;
    lastName?: string;
  },
) {
  if (ticket) {
    const { error } = await signUp.create({ strategy: "ticket", ticket, ...form });
    if (error ? isAboutTheForm(error) : signUp.status === "complete") return error;
  }
  return (await signUp.create({ emailAddress, ...form })).error;
}
