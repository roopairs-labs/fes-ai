// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { afterAll, beforeAll, beforeEach, describe, expect, mock, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { getFunctionName } from "convex/server";
import { ConvexError } from "convex/values";
import { PUBLIC_ALLOWLIST } from "@whirl/backend/convex/membership/publicAllowlist";

import type { AccessMe } from "@/lib/team-access";

/* The composer on the public /about page of the invite-only site. The
   stand-in Convex client answers like the server does: anything outside the
   public allowlist is refused without a seat, and useQuery throws a refusal
   (or a failure) into the render, which replaced the whole page with the
   error screen. */

let active = false;
let me: AccessMe;
let failing = false;
let asked: string[] = [];
let refused: string[] = [];
const answer = (query: unknown, args: unknown) => {
  if (args === "skip") return undefined;
  const name = getFunctionName(query as never);
  asked.push(name);
  if (name === "membership/access:me") return me;
  if (name in PUBLIC_ALLOWLIST) return undefined;
  if (failing) return new Error("Server Error");
  if (me.member) return undefined;
  refused.push(name);
  return new ConvexError({ code: me.signedIn ? "NOT_A_MEMBER" : "NOT_SIGNED_IN", message: "Refused." });
};

/* Copied before mocking: a mock replaces what the live module object holds,
   so calling "the real one" through it would call the mock forever. */
const convexReact = { ...(await import("convex/react")) };
mock.module("convex/react", () => ({
  ...convexReact,
  useConvexAuth: () =>
    active ? { isLoading: false, isAuthenticated: me.signedIn } : convexReact.useConvexAuth(),
  useMutation: (ref: never) => (active ? async () => undefined : convexReact.useMutation(ref)),
  useAction: (ref: never) => (active ? async () => undefined : convexReact.useAction(ref)),
  useQuery: (query: never, args: never) => {
    if (!active) return convexReact.useQuery(query, args);
    const result = answer(query, args);
    if (result instanceof Error) throw result;
    return result;
  },
  useQueries: (requests: Record<string, { query: never; args: never }>) =>
    active
      ? Object.fromEntries(Object.entries(requests).map(([key, { query, args }]) => [key, answer(query, args)]))
      : convexReact.useQueries(requests),
}));
const clerk = { ...(await import("@clerk/nextjs")) };
mock.module("@clerk/nextjs", () => ({
  ...clerk,
  useUser: () => (active ? { isLoaded: true, isSignedIn: false, user: null } : clerk.useUser()),
  useAuth: () => (active ? { isLoaded: true, isSignedIn: false, userId: null } : clerk.useAuth()),
}));
const autumn = { ...(await import("autumn-js/react")) };
mock.module("autumn-js/react", () => ({
  ...autumn,
  useCustomer: () =>
    active ? { customer: null, isLoading: false, error: null } : autumn.useCustomer(),
}));
const navigation = { ...(await import("next/navigation")) };
mock.module("next/navigation", () => ({
  ...navigation,
  useRouter: () => (active ? { push: () => {} } : navigation.useRouter()),
  usePathname: () => (active ? "/about" : navigation.usePathname()),
}));

const { HeroComposer } = await import("./hero-composer");

const SIGNED_OUT: AccessMe = { signedIn: false, mode: "invite_only", member: null, pendingRequest: null };
const WAITING: AccessMe = { ...SIGNED_OUT, signedIn: true, pendingRequest: { status: "pending", createdAt: 1 } };
const MEMBER: AccessMe = {
  ...SIGNED_OUT,
  signedIn: true,
  member: { workspaceId: "w1", workspaceName: "Acme", role: "member", email: "casey@acme.test" },
};

beforeAll(() => {
  active = true;
});
beforeEach(() => {
  failing = false;
  asked = [];
  refused = [];
});
afterAll(() => {
  active = false;
});

describe("the /about composer", () => {
  test("signed out, it renders and asks only for what anyone may read", () => {
    me = SIGNED_OUT;
    const html = renderToStaticMarkup(<HeroComposer />);
    expect(refused).toEqual([]);
    expect(html).toContain("<textarea");
  });

  test("signed in but still waiting for access, the same", () => {
    me = WAITING;
    const html = renderToStaticMarkup(<HeroComposer />);
    // The daily count still asks; a refusal there just hides the count.
    expect(refused.filter((name) => name !== "freeTier/usage:status")).toEqual([]);
    expect(html).toContain("<textarea");
  });

  test("for a member, it asks for the live model list and tier access", () => {
    me = MEMBER;
    renderToStaticMarkup(<HeroComposer />);
    expect(asked).toContain("models:listEnabled");
    expect(asked).toContain("models:tierAccess");
  });

  test("for a member, it stays up when every one of those requests fails", () => {
    me = MEMBER;
    failing = true;
    expect(renderToStaticMarkup(<HeroComposer />)).toContain("<textarea");
  });
});
