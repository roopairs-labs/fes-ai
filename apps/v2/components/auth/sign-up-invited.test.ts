// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { afterEach, expect, test } from "bun:test";

import type { InvitedAccount } from "@/lib/invited-account";
import { EMAIL_TAKEN, signUpInvited } from "./sign-up-invited";

/* What the form does with our server's answer. Clerk's sign-in is a stand-in
   that keeps what it was asked. */

const EMAIL = "dana@acme.test";
const FORM = { password: "correct horse battery", firstName: "Dana" };
const MADE = { userId: "user_dana", ticket: "the-ticket" };
const READY = { problem: "Your account is ready. Sign in below to join." };

class Refusal extends Error {
  static kind = "ClerkAPIResponseError";
  errors: { code: string }[];
  constructor(code: string) {
    super("Refused by Clerk");
    this.errors = [{ code }];
  }
}
const NO = new Refusal("form_password_incorrect");

/** The status a call leaves the sign-in at, or why Clerk refuses it. */
type Answers = { ticket?: string | Refusal; password?: string | Refusal; finalize?: Refusal };

/** Signs up with our server answering `account`. Clerk completes everything
 *  `answers` doesn't mention. */
async function signUp(account: InvitedAccount, answers: Answers = {}) {
  const asked: unknown[] = [];
  const reply = async (call: keyof Answers, params?: unknown) => {
    asked.push(params ? [call, params] : call);
    const answer = answers[call] ?? "complete";
    if (answer instanceof Refusal) return { error: answer };
    signIn.status = answer;
    return { error: null };
  };
  const signIn = {
    status: "needs_identifier",
    ticket: (params: unknown) => reply("ticket", params),
    password: (params: unknown) => reply("password", params),
    finalize: () => reply("finalize"),
  };
  const result = await signUpInvited(signIn as never, {
    email: EMAIL,
    form: FORM,
    makeAccount: async (form) => {
      asked.push(["makeAccount", form]);
      return account;
    },
    onCreated: (userId) => asked.push(["onCreated", userId]),
  });
  return { result, sent: asked[0], asked: asked.slice(1) };
}
const WITH_TICKET = ["ticket", { ticket: "the-ticket" }];
const WITH_PASSWORD = ["password", { identifier: EMAIL, password: FORM.password }];

const connected = (onLine: boolean) =>
  Object.defineProperty(navigator, "onLine", { value: onLine, configurable: true });
afterEach(() => connected(true));

test("our server makes the account, and its ticket signs them in", async () => {
  expect(await signUp(MADE)).toEqual({
    sent: ["makeAccount", FORM],
    result: "signed_in",
    asked: [["onCreated", "user_dana"], WITH_TICKET, "finalize"],
  });
});

test("an account whose ticket is missing or doesn't work opens with their password", async () => {
  const entered = [WITH_PASSWORD, "finalize"];
  expect(await signUp({ ...MADE, ticket: null })).toMatchObject({
    result: "signed_in",
    asked: [["onCreated", "user_dana"], ...entered],
  });
  expect(await signUp(MADE, { ticket: NO })).toMatchObject({
    result: "signed_in",
    asked: [["onCreated", "user_dana"], WITH_TICKET, ...entered],
  });
});

test("when that doesn't work either, it says the account is there", async () => {
  for (const answers of [{ password: NO }, { password: "needs_client_trust" }, { finalize: NO }]) {
    expect((await signUp(MADE, { ticket: NO, ...answers })).result).toEqual(READY);
  }
});

test("an account from an earlier try opens with the same password, anyone else's doesn't", async () => {
  expect(await signUp({ taken: true })).toMatchObject({ result: "signed_in", asked: [WITH_PASSWORD, "finalize"] });
  expect((await signUp({ taken: true }, { password: NO })).result).toEqual({ problem: EMAIL_TAKEN });
});

test("without an answer they may have an account by now, and if not they get the code", async () => {
  expect(await signUp(null)).toMatchObject({ result: "signed_in", asked: [WITH_PASSWORD, "finalize"] });
  /* Their password is right, and a new device takes one more step. */
  expect((await signUp(null, { password: "needs_client_trust" })).result).toEqual(READY);
  expect(await signUp(null, { password: NO })).toMatchObject({ result: "needs_code", asked: [WITH_PASSWORD] });
});

test("with no connection it's left to the code step to say so", async () => {
  connected(false);
  /* Clerk reports no error then, and nothing happened. */
  expect((await signUp(null, { password: "needs_identifier" })).result).toBe("needs_code");
});

test("someone who signed in from another tab meanwhile isn't told to sign in", async () => {
  const taken = new Refusal("session_exists");
  for (const account of [MADE, { taken: true } as const, null]) {
    expect((await signUp(account, { ticket: taken, password: taken })).result).toBe("signed_in_elsewhere");
  }
});

test("a refused password is theirs to change, so nothing else is tried", async () => {
  expect(await signUp({ refused: "Found in a data breach." })).toMatchObject({
    result: { problem: "Found in a data breach." },
    asked: [],
  });
});
