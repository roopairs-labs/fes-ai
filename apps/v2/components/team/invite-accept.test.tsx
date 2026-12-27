// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

import type { InvitePreview, InviteState } from "@/lib/team-access";

/* /invite/<token> as a person sees it, signed in or out. The page and its
   card run for real; only the Convex, Clerk and router hooks are stood in
   for, and only while this file's tests run. */

const EMAIL = "dee@acme.test";

let active = false;
/** Clerk's answer; undefined while its script loads. */
let signedIn: boolean | undefined;
/** Convex's answer, which arrives a moment after Clerk's. */
let confirmed = false;
let preview: InvitePreview | null | Error;

const convex = { ...(await import("convex/react")) };
mock.module("convex/react", () => ({
  ...convex,
  useConvexAuth: () =>
    active ? { isLoading: false, isAuthenticated: confirmed } : convex.useConvexAuth(),
  useMutation: (ref: unknown) =>
    active ? async () => undefined : convex.useMutation(ref as never),
  useQueries: (requests: unknown) =>
    active ? { preview } : convex.useQueries(requests as never),
}));
const clerk = { ...(await import("@clerk/nextjs")) };
mock.module("@clerk/nextjs", () => ({
  ...clerk,
  useClerk: () => (active ? { signOut: async () => {} } : clerk.useClerk()),
  useUser: () => {
    if (!active) return clerk.useUser();
    const user = signedIn ? { id: "u1", primaryEmailAddress: { emailAddress: EMAIL } } : null;
    return { isLoaded: signedIn !== undefined, isSignedIn: signedIn, user };
  },
}));
const navigation = { ...(await import("next/navigation")) };
mock.module("next/navigation", () => ({
  ...navigation,
  useRouter: () => (active ? { push: () => {} } : navigation.useRouter()),
}));

const { InviteAccept } = await import("./invite-accept");
const { InviteCard } = await import("./invite-card");

const words = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ").trim();
const read = (markup: string) => ({
  text: words(markup),
  buttons: [...markup.matchAll(/<button[^>]*>(.*?)<\/button>/g)].map((match) => words(match[1])),
  disabled: /<button[^>]* disabled=""/.test(markup),
  loading: markup.includes('aria-label="Loading"'),
});

const invite = (status: string): InvitePreview => ({
  workspaceName: "Acme Kitchens",
  email: "d**@acme.test",
  role: "member",
  status,
});

function open(
  link: string | null | Error,
  as: { signedIn: boolean | undefined; confirmed?: boolean },
) {
  signedIn = as.signedIn;
  confirmed = as.confirmed ?? as.signedIn === true;
  preview = typeof link === "string" ? invite(link) : link;
  return read(renderToStaticMarkup(<InviteAccept token="tok" />));
}

/** A face the page only reaches once accept has been refused. */
function refused(state: InviteState) {
  const noop = () => {};
  return read(
    renderToStaticMarkup(
      <InviteCard
        state={state}
        preview={invite("valid")}
        signedIn
        accountEmail={EMAIL}
        onAccept={noop}
        onSignIn={noop}
        onSignOut={noop}
        onContinue={noop}
      />,
    ),
  );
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

  test("right after signing in, before Convex confirms: still never says to sign in again", () => {
    const page = open("used", { signedIn: true, confirmed: false });
    expect(page.buttons).toEqual(["Open FES AI"]);
    expect(page.text).not.toMatch(/sign in/i);
  });
});

test("every other invite keeps its own next step", () => {
  const buttons = (status: string) =>
    [false, true].map((signedIn) => open(status, { signedIn }).buttons);
  expect(buttons("valid")).toEqual([["Create account", "Sign in to accept"], ["Accept invite"]]);
  expect(buttons("expired")).toEqual([["Go to FES AI"], ["Go to FES AI"]]);
  expect(buttons("revoked")).toEqual([["Go to FES AI"], ["Go to FES AI"]]);
});

test("a link that is no invite, or won't load, still has a way on", () => {
  expect(open(null, { signedIn: false }).buttons).toEqual(["Go to FES AI"]);
  const failed = open(new Error("offline"), { signedIn: false });
  expect(failed.text).toContain("Couldn't load this invite");
  expect(failed.buttons).toEqual(["Retry"]);
});

describe("while the page finds out who is looking", () => {
  test("a valid or used invite waits; it never guesses signed out", () => {
    for (const status of ["valid", "used"]) {
      const page = open(status, { signedIn: undefined });
      expect(page.loading).toBe(true);
      expect(page.buttons).toEqual([]);
    }
  });

  test("an expired invite says so at once", () => {
    expect(open("expired", { signedIn: undefined }).text).toContain("This invite expired");
  });

  test("Accept can't be pressed until Convex has confirmed the sign-in", () => {
    const waiting = open("valid", { signedIn: true, confirmed: false });
    expect(waiting.buttons).toEqual(["Accept invite"]);
    expect(waiting.disabled).toBe(true);
    expect(open("valid", { signedIn: true }).disabled).toBe(false);
  });
});

describe("when accept is refused", () => {
  test("wrong account: names the account they are in and switches", () => {
    const page = refused("wrong_email");
    expect(page.text).toContain("Wrong account");
    expect(page.text).toContain("You're signed in as dee@acme.test.");
    expect(page.buttons).toEqual(["Switch account"]);
  });

  test("already in another workspace: says to leave it and opens the app", () => {
    const page = refused("other_workspace");
    expect(page.text).toContain("You're already in another workspace");
    expect(page.text).toMatch(/leave yours first/i);
    expect(page.buttons).toEqual(["Open FES AI"]);
  });

  test("another account with this email has the seat: switch to it or ask an admin", () => {
    const page = refused("seat_taken");
    expect(page.text).toContain("This email already has a seat");
    expect(page.text).toMatch(/ask an admin/i);
    expect(page.buttons).toEqual(["Switch account"]);
  });
});
