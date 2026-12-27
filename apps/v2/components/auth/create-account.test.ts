// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { expect, test } from "bun:test";

import { createAccount } from "./create-account";

/* Making an account with and without a ticket. Clerk's sign-up is a stand-in
   that answers each attempt in turn and keeps what it was sent. */

const FORM = { password: "correct horse battery", firstName: "Dana" };
const EMAIL = "dana@acme.test";
const WITH_TICKET = { strategy: "ticket", ticket: "the-ticket", ...FORM };
const WITH_EMAIL = { emailAddress: EMAIL, ...FORM };

class ClerkRefusal extends Error {
  static kind = "ClerkAPIResponseError";
  errors: { code: string; meta: { paramName?: string } }[];
  constructor(code: string, paramName?: string) {
    super(code);
    this.errors = [{ code, meta: { paramName } }];
  }
}

async function attempt(ticket: string | null, ...answers: (string | ClerkRefusal)[]) {
  const sent: unknown[] = [];
  const signUp = {
    status: "missing_requirements",
    async create(params: unknown) {
      sent.push(params);
      const answer = answers[sent.length - 1];
      if (typeof answer !== "string") return { error: answer };
      signUp.status = answer;
      return { error: null };
    },
  };
  const error = await createAccount(signUp as never, { emailAddress: EMAIL, ticket, ...FORM });
  return { sent, error: error?.message ?? null, status: signUp.status };
}

test("with a ticket the account is made in one go, with no code to type", async () => {
  expect(await attempt("the-ticket", "complete")).toEqual({
    sent: [WITH_TICKET],
    error: null,
    status: "complete",
  });
});

test("without one Clerk gets the address, and will want a code", async () => {
  expect((await attempt(null, "missing_requirements")).sent).toEqual([WITH_EMAIL]);
});

test("a ticket Clerk won't take, or that isn't enough, falls back to the code", async () => {
  for (const answer of [new ClerkRefusal("ticket_expired_code", "ticket"), new ClerkRefusal("internal_clerk_error"), "missing_requirements"]) {
    expect(await attempt("the-ticket", answer, "missing_requirements")).toEqual({
      sent: [WITH_TICKET, WITH_EMAIL],
      error: null,
      status: "missing_requirements",
    });
  }
});

test("a refused password is theirs to change, so nothing else is tried", async () => {
  expect(await attempt("the-ticket", new ClerkRefusal("form_password_pwned", "password"))).toMatchObject({
    sent: [WITH_TICKET],
    error: "form_password_pwned",
  });
});
