// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import type { ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import type { AccessMe } from "@/lib/team-access";

/* The gate as someone without a seat sees it. The gate and its screens run
   for real; only the Convex and Clerk hooks are stood in for, and only while
   this file's tests run. */

const EMAIL = "dana@acme.test";

let active = false;
let me: AccessMe | undefined;
/** What the screen asked Clerk to do. */
let asked: unknown[][] = [];
/** What each button on the last screen does. */
let presses = new Map<string, () => void>();

const convex = { ...(await import("convex/react")) };
mock.module("convex/react", () => ({
  ...convex,
  useConvexAuth: () => (active ? { isLoading: false, isAuthenticated: true } : convex.useConvexAuth()),
  useMutation: (ref: unknown) => (active ? async () => undefined : convex.useMutation(ref as never)),
  useQueries: (requests: unknown) => (active ? { me } : convex.useQueries(requests as never)),
}));
const clerk = { ...(await import("@clerk/nextjs")) };
const clerkInTests = {
  openUserProfile: (...args: unknown[]) => void asked.push(["openUserProfile", ...args]),
  signOut: async (...args: unknown[]) => void asked.push(["signOut", ...args]),
};
mock.module("@clerk/nextjs", () => ({
  ...clerk,
  useClerk: () => (active ? clerkInTests : clerk.useClerk()),
  useUser: () => {
    if (!active) return clerk.useUser();
    const user = { id: "u1", fullName: "Dana Ortiz", primaryEmailAddress: { emailAddress: EMAIL } };
    return { isLoaded: true, isSignedIn: true, user };
  },
}));
const ui = { ...(await import("@/components/ui/button")) };
mock.module("@/components/ui/button", () => ({
  ...ui,
  Button: (props: ComponentProps<typeof ui.Button>) => {
    if (active) presses.set(String(props.children), props.onClick as () => void);
    return <ui.Button {...props} />;
  },
}));

const { AccessGate } = await import("./access-gate-connected");

const words = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ").trim();

function gate(answer: Partial<AccessMe>) {
  me = { signedIn: true, mode: "invite_only", member: null, pendingRequest: null, ...answer };
  asked = [];
  presses = new Map();
  const markup = renderToStaticMarkup(
    <AccessGate pathname="/">
      <p>CHAT APP</p>
    </AccessGate>,
  );
  return {
    heading: words(/<h1[^>]*>(.*?)<\/h1>/.exec(markup)?.[1] ?? ""),
    text: words(markup),
    buttons: [...markup.matchAll(/<button[^>]*>(.*?)<\/button>/g)].map((match) => words(match[1])),
    press: (label: string) => presses.get(label)?.(),
  };
}

beforeAll(() => {
  active = true;
});
afterAll(() => {
  active = false;
});

describe("the account line", () => {
  for (const [status, heading] of [
    [null, "Request access"],
    ["pending", "Request received"],
    ["denied", "Request not approved"],
  ] as const) {
    test(`"${heading}" ends with who is signed in, their account and the only way out`, () => {
      const screen = gate({ pendingRequest: status && { status, createdAt: 1 } });
      expect(screen.heading).toBe(heading);
      expect(screen.text).toEndWith(`Signed in as ${EMAIL} Account Sign out`);
      expect(screen.buttons.filter((label) => label === "Sign out")).toHaveLength(1);
    });
  }

  test("Account opens Clerk's account window, and Sign out ends on the front page", () => {
    const screen = gate({});
    screen.press("Account");
    expect(asked).toEqual([["openUserProfile"]]);
    screen.press("Sign out");
    expect(asked).toEqual([["openUserProfile"], ["signOut", { redirectUrl: "/" }]]);
  });

  test("a signed-out visitor doesn't get one", () => {
    expect(gate({ signedIn: false }).text).not.toContain("Signed in as");
  });
});
