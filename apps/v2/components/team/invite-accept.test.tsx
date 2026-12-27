// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

import type { InvitePreview } from "@/lib/team-access";

/* /invite/<token> as a person sees it, signed in or out. The page and its
   card run for real; only the Convex, Clerk and router hooks are stood in
   for, and only while this file's tests run. */

let active = false;
let signedIn = false;
let preview: InvitePreview;

const convex = { ...(await import("convex/react")) };
mock.module("convex/react", () => ({
  ...convex,
  useConvexAuth: () =>
    active ? { isLoading: false, isAuthenticated: signedIn } : convex.useConvexAuth(),
  useMutation: (ref: unknown) =>
    active ? async () => undefined : convex.useMutation(ref as never),
  useQueries: (requests: unknown) =>
    active ? { preview } : convex.useQueries(requests as never),
}));
const clerk = { ...(await import("@clerk/nextjs")) };
mock.module("@clerk/nextjs", () => ({
  ...clerk,
  useClerk: () => (active ? { signOut: async () => {} } : clerk.useClerk()),
  useUser: () => (active ? { user: null } : clerk.useUser()),
}));
const navigation = { ...(await import("next/navigation")) };
mock.module("next/navigation", () => ({
  ...navigation,
  useRouter: () => (active ? { push: () => {} } : navigation.useRouter()),
}));

const { InviteAccept } = await import("./invite-accept");

function open(status: string, as: { signedIn: boolean }) {
  signedIn = as.signedIn;
  preview = { workspaceName: "Acme Kitchens", email: "d**@acme.test", role: "member", status };
  const markup = renderToStaticMarkup(<InviteAccept token="tok" />);
  const words = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ").trim();
  return {
    text: words(markup),
    buttons: [...markup.matchAll(/<button[^>]*>(.*?)<\/button>/g)].map((match) => words(match[1])),
  };
}

beforeAll(() => {
  active = true;
});
afterAll(() => {
  active = false;
});

describe("reopening an invite that was already used", () => {
  test("signed out: says to sign in and has the button to do it", () => {
    const page = open("used", { signedIn: false });
    expect(page.buttons).toEqual(["Sign in"]);
    expect(page.text).toContain("This invite was already used");
    expect(page.text).toContain("If that was you, sign in to open FES AI.");
  });

  test("signed in: leads into the app and never says to sign in again", () => {
    const page = open("used", { signedIn: true });
    expect(page.buttons).toEqual(["Open FES AI"]);
    expect(page.text).toContain("This invite was already used");
    expect(page.text).toContain("If that was you, open FES AI to continue.");
    expect(page.text).not.toMatch(/sign in/i);
  });
});

test("every other invite keeps its own next step", () => {
  const buttons = (status: string) =>
    [false, true].map((signedIn) => open(status, { signedIn }).buttons);
  expect(buttons("valid")).toEqual([["Sign in to accept"], ["Accept invite"]]);
  expect(buttons("expired")).toEqual([[], []]);
  expect(buttons("revoked")).toEqual([[], []]);
});
