// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

import type { InvitePreview, InviteState } from "@/lib/team-access";

/* /invite/<token> as a person sees it, signed in or out. The page, its card
   and its forms run for real; only the Convex, Clerk and router hooks are
   stood in for, and only while this file's tests run. */

const EMAIL = "dee@acme.test";

let active = false;
/** Clerk's answer; undefined while its script loads. */
let signedIn: boolean | undefined;
let preview: InvitePreview | null | Error;

const convex = { ...(await import("convex/react")) };
mock.module("convex/react", () => ({
  ...convex,
  useConvexConnectionState: () =>
    active
      ? { isWebSocketConnected: true, hasEverConnected: true, connectionCount: 1 }
      : convex.useConvexConnectionState(),
  useMutation: (ref: unknown) =>
    active ? async () => undefined : convex.useMutation(ref as never),
  useQueries: (requests: unknown) =>
    active ? { preview } : convex.useQueries(requests as never),
  useQuery: (query: never, args: never) =>
    active ? { mode: "invite_only" } : convex.useQuery(query, args),
}));
const environment = { userSettings: { attributes: { first_name: { enabled: true } } } };
const clerk = { ...(await import("@clerk/nextjs")) };
mock.module("@clerk/nextjs", () => ({
  ...clerk,
  useClerk: () =>
    active ? { signOut: async () => {}, __internal_environment: environment } : clerk.useClerk(),
  useSignIn: () => (active ? { signIn: {} } : clerk.useSignIn()),
  useSignUp: () => (active ? { signUp: {} } : clerk.useSignUp()),
  useUser: () => {
    if (!active) return clerk.useUser();
    const user = signedIn ? { id: "u1", primaryEmailAddress: { emailAddress: EMAIL } } : null;
    return { isLoaded: signedIn !== undefined, isSignedIn: signedIn, user };
  },
}));
const navigation = { ...(await import("next/navigation")) };
mock.module("next/navigation", () => ({
  ...navigation,
  useRouter: () => (active ? { push: () => {}, replace: () => {} } : navigation.useRouter()),
}));

const { InviteAccept } = await import("./invite-accept");
const { InviteCard } = await import("./invite-card");

const words = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ").trim();
const read = (markup: string) => ({
  markup,
  text: words(markup),
  buttons: [...markup.matchAll(/<button[^>]*>(.*?)<\/button>/g)].map((match) => words(match[1])),
  labels: [...markup.matchAll(/<label[^>]*>(.*?)<\/label>/g)].map((match) => words(match[1])),
  disabled: /<button[^>]* (disabled=""|aria-disabled="true")/.test(markup),
  loading: markup.includes('aria-label="Loading"'),
});

const invite = (over: Partial<InvitePreview> = {}): InvitePreview => ({
  workspaceName: "Acme Kitchens",
  inviterName: "Olive Owner",
  email: EMAIL,
  role: "member",
  status: "valid",
  viewer: "signed_out",
  ...over,
});

function open(link: Partial<InvitePreview> | null | Error, as: { signedIn: boolean | undefined }) {
  signedIn = as.signedIn;
  preview =
    link === null || link instanceof Error
      ? link
      : invite({ viewer: signedIn ? "invited" : "signed_out", ...link });
  return read(renderToStaticMarkup(<InviteAccept token="tok" />));
}

function card(state: InviteState, props: Partial<Parameters<typeof InviteCard>[0]> = {}) {
  const noop = () => {};
  return read(
    renderToStaticMarkup(
      <InviteCard
        state={state}
        preview={invite({ viewer: "invited" })}
        signedIn
        accountEmail={EMAIL}
        onAccept={noop}
        onSignIn={noop}
        onSignOut={noop}
        onContinue={noop}
        {...props}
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

describe("a valid invite, signed out", () => {
  test("is the sign-up form, with the invited email filled in and locked", () => {
    const page = open({}, { signedIn: false });
    expect(page.text).toContain("Join Acme Kitchens");
    expect(page.text).toContain("Olive Owner invited you to join as a member.");
    expect(page.labels).toEqual(["Email", "Name", "Password"]);
    expect(page.markup).toMatch(/<input(?=[^>]*type="email")(?=[^>]*value="dee@acme.test")(?=[^>]*readOnly="")/i);
    expect(page.buttons).toContain("Create account");
  });

  test("someone with an account can sign in instead", () => {
    const page = open({}, { signedIn: false });
    expect(page.text).toContain("Already have an account?");
    expect(page.buttons).toContain("Sign in");
  });

  test("never sends them to ask for beta access", () => {
    expect(open({}, { signedIn: false }).text).not.toMatch(/beta/i);
  });
});

describe("reopening an invite that was already used", () => {
  test("signed out: says to sign in and has the button to do it", () => {
    const page = open({ status: "used" }, { signedIn: false });
    expect(page.buttons).toEqual(["Sign in"]);
    expect(page.text).toContain("This invite was already used");
    expect(page.text).toContain("If that was you, sign in to open FES AI.");
  });

  test("signed in: leads into the app and never says to sign in again", () => {
    const page = open({ status: "used" }, { signedIn: true });
    expect(page.buttons).toEqual(["Open FES AI"]);
    expect(page.text).toContain("This invite was already used");
    expect(page.text).toContain("If that was you, open FES AI to continue.");
    expect(page.text).not.toMatch(/sign in/i);
  });

  test("right after signing in, before Convex confirms: still never says to sign in again", () => {
    const page = open({ status: "used", viewer: "signed_out" }, { signedIn: true });
    expect(page.buttons).toEqual(["Open FES AI"]);
    expect(page.text).not.toMatch(/sign in/i);
  });
});

test("every other invite keeps its own next step", () => {
  const buttons = (status: string) =>
    [false, true].map((signedIn) => open({ status }, { signedIn }).buttons);
  expect(open({}, { signedIn: true }).buttons).toEqual(["Accept invite"]);
  for (const status of ["expired", "revoked", "replaced"]) {
    expect(buttons(status)).toEqual([["Go to FES AI"], ["Go to FES AI"]]);
  }
});

test("a dead link sends people to the team, since whoever sent it may have left", () => {
  for (const status of ["expired", "revoked", "replaced"]) {
    expect(open({ status }, { signedIn: false }).text).toMatch(/ask someone on the team/i);
  }
  expect(open(null, { signedIn: false }).text).toMatch(/ask someone on the team/i);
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
      const page = open({ status }, { signedIn: undefined });
      expect(page.loading).toBe(true);
      expect(page.buttons).toEqual([]);
    }
  });

  test("an expired invite says so at once", () => {
    expect(open({ status: "expired" }, { signedIn: undefined }).text).toContain("This invite expired");
  });

  test("Accept can't be pressed until the server knows the person's email", () => {
    for (const viewer of ["signed_out", "confirming"] as const) {
      const waiting = open({ viewer }, { signedIn: true });
      expect(waiting.buttons).toEqual(["Accept invite"]);
      expect(waiting.disabled).toBe(true);
    }
    expect(open({}, { signedIn: true }).disabled).toBe(false);
  });

  test("an email that takes long to confirm says so, and that the link keeps working", () => {
    const page = card("unconfirmed", { onRetry: () => {} });
    expect(page.text).toContain("Still confirming your email");
    expect(page.text).toMatch(/open this link again later/i);
    expect(page.buttons).toEqual(["Retry"]);
  });
});

describe("signed in", () => {
  test("Accept says which account joins", () => {
    expect(open({}, { signedIn: true }).text).toContain("Signed in as dee@acme.test");
  });

  test("while joining, the button is shut, keeps the focus and says so out loud", () => {
    const page = card("ready", { joining: true });
    expect(page.buttons).toEqual(["Joining"]);
    expect(page.disabled).toBe(true);
    expect(page.markup).not.toContain(' disabled=""');
    expect(page.markup).toMatch(/role="status"[^>]*>Joining Acme Kitchens</);
  });

  test("with no connection it says why joining takes so long", () => {
    const page = card("ready", { joining: true, offline: true });
    expect(page.text).toContain("You're offline. You'll join as soon as you're back online.");
    expect(card("ready", { offline: true }).text).not.toMatch(/offline/i);
  });

  test("once accepted it keeps saying Joining until the app opens", () => {
    expect(card("accepted", { joining: true }).buttons).toEqual(["Joining"]);
  });

  test("with another account: names both, before Accept is ever offered", () => {
    const page = open({ viewer: "other", email: "sam@acme.test" }, { signedIn: true });
    expect(page.text).toContain("Wrong account");
    expect(page.text).toContain("You're signed in as dee@acme.test, and this invite is for sam@acme.test.");
    expect(page.buttons).toEqual(["Switch account"]);
  });
});

describe("when accept is refused", () => {
  test("already in another workspace: says to leave it and opens the app", () => {
    const page = card("other_workspace");
    expect(page.text).toContain("You're already in another workspace");
    expect(page.text).toMatch(/leave yours first/i);
    expect(page.text).toMatch(/or ask for an invite to a different email/i);
    expect(page.buttons).toEqual(["Open FES AI"]);
  });

  test("another account with this email has the seat: switch to it or ask an admin", () => {
    const page = card("seat_taken");
    expect(page.text).toContain("This email already has a seat");
    expect(page.text).toMatch(/ask an admin/i);
    expect(page.buttons).toEqual(["Switch account"]);
  });
});
