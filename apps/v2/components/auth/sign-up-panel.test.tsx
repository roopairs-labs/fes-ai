// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { afterAll, beforeAll, expect, mock, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

import type { ClerkEnvironmentLike } from "./auth-strategies";

/* The sign-up form as it opens. Only the Clerk, Convex and router hooks are
   stood in for, and only while this file's tests run. */

let active = false;
let environment: ClerkEnvironmentLike;

const clerk = { ...(await import("@clerk/nextjs")) };
mock.module("@clerk/nextjs", () => ({
  ...clerk,
  useClerk: () => (active ? { __internal_environment: environment } : clerk.useClerk()),
  useSignIn: () => (active ? { signIn: {} } : clerk.useSignIn()),
  useSignUp: () => (active ? { signUp: {} } : clerk.useSignUp()),
}));
const convex = { ...(await import("convex/react")) };
mock.module("convex/react", () => ({
  ...convex,
  useQuery: (query: never, args: never) =>
    active ? { mode: "invite_only" } : convex.useQuery(query, args),
  useQueries: (queries: never) => (active ? {} : convex.useQueries(queries)),
}));

const { SignUpPanel } = await import("./sign-up-panel");

const withName = (enabled: boolean) => ({ userSettings: { attributes: { first_name: { enabled } } } });
const markupFor = (env: ClerkEnvironmentLike, invitedEmail?: string) => {
  environment = env;
  return renderToStaticMarkup(
    <SignUpPanel onSwitch={() => {}} onDone={() => {}} {...(invitedEmail ? { invitedEmail } : {})} />,
  );
};
const labels = (env: ClerkEnvironmentLike) =>
  [...markupFor(env).matchAll(/<label[^>]*>(.*?)<\/label>/g)].map((match) => match[1]);
/** The attributes of the field with this autocomplete. */
const field = (markup: string, autoComplete: string) =>
  new RegExp(`<input[^>]*autoComplete="${autoComplete}"[^>]*>`, "i").exec(markup)?.[0] ?? "";

beforeAll(() => {
  active = true;
});
afterAll(() => {
  active = false;
});

test("signing up asks for a name when Clerk keeps one", () => {
  expect(labels(withName(true))).toEqual(["Email", "Name", "Password"]);
});

test("from an invite, the email is the invited one and can't be changed", () => {
  const markup = markupFor(withName(true), "dana@acme.test");
  expect(field(markup, "email")).toContain('value="dana@acme.test"');
  expect(field(markup, "email")).toMatch(/readOnly=""/i);
  expect(field(markup, "name")).toMatch(/autoFocus=""/i);
  expect(markup).not.toContain("Create your account");
});

test("otherwise the email is theirs to type", () => {
  const email = field(markupFor(withName(true)), "email");
  expect(email).not.toMatch(/readOnly/i);
  expect(email).toMatch(/autoFocus=""/i);
});

test("without it, or before Clerk has loaded, there is no field Clerk would refuse", () => {
  expect(labels(withName(false))).toEqual(["Email", "Password"]);
  expect(labels({ userSettings: {} })).toEqual(["Email", "Password"]);
  expect(labels(undefined)).toEqual(["Email", "Password"]);
});
