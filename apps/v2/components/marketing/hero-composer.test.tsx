// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { afterAll, beforeAll, beforeEach, describe, expect, mock, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { getFunctionName } from "convex/server";
import { ConvexError } from "convex/values";
import { PUBLIC_ALLOWLIST } from "@whirl/backend/convex/membership/publicAllowlist";

/* The composer on the public /about page, for someone who is not signed in to
   the invite-only site. The stand-in Convex client answers like the server
   does: anything outside the public allowlist is refused, and useQuery throws
   a refusal into the render, which used to replace the whole page with the
   error screen. */

let active = false;
let signedIn = false;
let asked: string[] = [];
let refused: string[] = [];
const answer = (query: unknown, args: unknown) => {
  if (args === "skip") return undefined;
  const name = getFunctionName(query as never);
  asked.push(name);
  if (signedIn || name in PUBLIC_ALLOWLIST) return undefined;
  refused.push(name);
  return new ConvexError({ code: "NOT_SIGNED_IN", message: "Sign in to continue." });
};

/* Copied before mocking: a mock replaces what the live module object holds,
   so calling "the real one" through it would call the mock forever. */
const convexReact = { ...(await import("convex/react")) };
mock.module("convex/react", () => ({
  ...convexReact,
  useConvexAuth: () =>
    active ? { isLoading: false, isAuthenticated: signedIn } : convexReact.useConvexAuth(),
  useMutation: (ref: never) => (active ? async () => undefined : convexReact.useMutation(ref)),
  useAction: (ref: never) => (active ? async () => undefined : convexReact.useAction(ref)),
  useQuery: (query: never, args: never) => {
    if (!active) return convexReact.useQuery(query, args);
    const result = answer(query, args);
    if (result) throw result;
    return undefined;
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

beforeAll(() => {
  active = true;
});
beforeEach(() => {
  asked = [];
  refused = [];
});
afterAll(() => {
  active = false;
});

describe("the /about composer", () => {
  test("signed out, it renders and asks only for what anyone may read", () => {
    signedIn = false;
    const html = renderToStaticMarkup(<HeroComposer />);
    expect(refused).toEqual([]);
    expect(html).toContain("<textarea");
  });

  test("signed in, it still asks for the live model list and tier access", () => {
    signedIn = true;
    renderToStaticMarkup(<HeroComposer />);
    expect(asked).toContain("models:listEnabled");
    expect(asked).toContain("models:tierAccess");
  });
});
