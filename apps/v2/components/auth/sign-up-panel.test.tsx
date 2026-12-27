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
  useSignUp: () => (active ? { signUp: {} } : clerk.useSignUp()),
}));
const convex = { ...(await import("convex/react")) };
mock.module("convex/react", () => ({
  ...convex,
  useQuery: (query: never, args: never) =>
    active ? { mode: "invite_only" } : convex.useQuery(query, args),
}));

const { SignUpPanel } = await import("./sign-up-panel");

const labels = (env: ClerkEnvironmentLike) => {
  environment = env;
  const markup = renderToStaticMarkup(<SignUpPanel onSwitch={() => {}} onDone={() => {}} />);
  return [...markup.matchAll(/<label[^>]*>(.*?)<\/label>/g)].map((match) => match[1]);
};
const withName = (enabled: boolean) => ({ userSettings: { attributes: { first_name: { enabled } } } });

beforeAll(() => {
  active = true;
});
afterAll(() => {
  active = false;
});

test("signing up asks for a name when Clerk keeps one", () => {
  expect(labels(withName(true))).toEqual(["Email", "Name", "Password"]);
});

test("without it, or before Clerk has loaded, there is no field Clerk would refuse", () => {
  expect(labels(withName(false))).toEqual(["Email", "Password"]);
  expect(labels({ userSettings: {} })).toEqual(["Email", "Password"]);
  expect(labels(undefined)).toEqual(["Email", "Password"]);
});
