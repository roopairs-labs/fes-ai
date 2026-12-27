// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { afterAll, beforeAll, expect, mock, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

/* The sign-in form as it opens. Only Clerk's hooks are stood in for, and only
   while this file's tests run. */

let active = false;

const clerk = { ...(await import("@clerk/nextjs")) };
mock.module("@clerk/nextjs", () => ({
  ...clerk,
  useClerk: () => (active ? { __internal_environment: undefined } : clerk.useClerk()),
  useSignIn: () => (active ? { signIn: {} } : clerk.useSignIn()),
}));

const { SignInPanel } = await import("./sign-in-panel");

/** The attributes of the field with this autocomplete. */
const field = (autoComplete: string, invitedEmail?: string) => {
  const markup = renderToStaticMarkup(
    <SignInPanel onSwitch={() => {}} onDone={() => {}} {...(invitedEmail ? { invitedEmail } : {})} />,
  );
  return new RegExp(`<input[^>]*autoComplete="${autoComplete}"[^>]*>`, "i").exec(markup)?.[0] ?? "";
};

beforeAll(() => {
  active = true;
});
afterAll(() => {
  active = false;
});

test("from an invite, the email is the invited one, and typing starts at the password", () => {
  const email = field("email", "dana@acme.test");
  expect(email).toContain('value="dana@acme.test"');
  expect(email).toMatch(/readOnly=""/i);
  expect(email).not.toMatch(/autoFocus/i);
  expect(field("current-password", "dana@acme.test")).toMatch(/autoFocus=""/i);
});

test("otherwise the email is theirs to type", () => {
  const email = field("email");
  expect(email).toContain('value=""');
  expect(email).not.toMatch(/readOnly/i);
  expect(email).toMatch(/autoFocus=""/i);
  expect(field("current-password")).not.toMatch(/autoFocus/i);
});
