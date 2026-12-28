// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, jest, mock, test } from "bun:test";
import { act, type ComponentProps } from "react";

import type { AuthPanels } from "@/components/auth/auth-panels";
import type { InvitePreview } from "@/lib/team-access";
import { mountInTest } from "./mount-in-test";

/* What /invite/<token> does once it is open: joining, waiting, losing the
   connection and switching accounts. The page and its card run for real, with
   effects and timers. The forms and their dialog, Clerk, Convex and the router
   are stood in for, and only while this file's tests run. */

const DEE = { id: "user_dee", primaryEmailAddress: { emailAddress: "dee@acme.test" } };
const ONLINE = { isWebSocketConnected: true, hasEverConnected: true, connectionCount: 1 };
const OFFLINE = { ...ONLINE, isWebSocketConnected: false };

let active = false;
let user: typeof DEE | null | undefined;
let preview: InvitePreview | undefined;
let connection: typeof ONLINE;
/** How the server answers Accept. */
let answer: () => Promise<void>;
let signOut: () => Promise<void>;
/** What the page asked for, in order. */
let asked: unknown[][];
let form: ComponentProps<typeof AuthPanels> | undefined;
let page: Awaited<ReturnType<typeof mountInTest>>;
const buttons = new Map<string, { disabled?: boolean; onClick: () => void }>();

const acceptInvite = (args: unknown) => {
  asked.push(["accept", args]);
  return answer();
};
const router = {
  push: (to: string) => void asked.push(["push", to]),
  replace: (to: string) => void asked.push(["replace", to]),
};

const convex = { ...(await import("convex/react")) };
mock.module("convex/react", () => ({
  ...convex,
  useConvexConnectionState: () => (active ? connection : convex.useConvexConnectionState()),
  useMutation: (ref: unknown) => (active ? acceptInvite : convex.useMutation(ref as never)),
  useQueries: (requests: unknown) => (active ? { preview } : convex.useQueries(requests as never)),
}));
const clerk = { ...(await import("@clerk/nextjs")) };
const clerkInTests = {
  signOut: async (leave: () => unknown) => {
    asked.push(["signOut"]);
    await signOut();
    await leave();
  },
};
mock.module("@clerk/nextjs", () => ({
  ...clerk,
  useAuth: () =>
    active ? { isLoaded: user !== undefined, isSignedIn: !!user, userId: user && user.id } : clerk.useAuth(),
  useClerk: () => (active ? clerkInTests : clerk.useClerk()),
  useUser: () => (active ? { isLoaded: user !== undefined, isSignedIn: user === undefined ? undefined : !!user, user } : clerk.useUser()),
}));
const navigation = { ...(await import("next/navigation")) };
mock.module("next/navigation", () => ({
  ...navigation,
  useRouter: () => (active ? router : navigation.useRouter()),
}));
const panels = { ...(await import("@/components/auth/auth-panels")) };
mock.module("@/components/auth/auth-panels", () => ({
  ...panels,
  AuthPanels: (props: ComponentProps<typeof AuthPanels>) => {
    if (!active) return <panels.AuthPanels {...props} />;
    form = props;
    return "THE FORM";
  },
}));
const modal = { ...(await import("@/components/auth/auth-modal")) };
mock.module("@/components/auth/auth-modal", () => ({
  ...modal,
  AuthModal: (props: ComponentProps<typeof modal.AuthModal>) => {
    if (!active) return <modal.AuthModal {...props} />;
    return props.open ? "THE DIALOG" : null;
  },
}));
const ui = { ...(await import("@/components/ui/button")) };
mock.module("@/components/ui/button", () => ({
  ...ui,
  Button: (props: ComponentProps<typeof ui.Button>) => {
    if (active) buttons.set([props.children].flat().findLast((child) => typeof child === "string") ?? "", props as never);
    return <ui.Button {...props} />;
  },
}));

const { InviteAccept } = await import("./invite-accept");
const { OnePersonPerPage } = await import("@/components/one-person-per-page");

const invite = (viewer: InvitePreview["viewer"], over: Partial<InvitePreview> = {}): InvitePreview => ({
  workspaceName: "Acme Kitchens",
  inviterName: "Olive Owner",
  email: "dee@acme.test",
  role: "member",
  status: "valid",
  viewer,
  ...over,
});

type World = { user?: typeof user; preview?: typeof preview; connection?: typeof connection };
const become = (next: World) => {
  if ("user" in next) user = next.user;
  if ("preview" in next) preview = next.preview;
  if (next.connection) connection = next.connection;
  return <InviteAccept token="tok" />;
};
const open = async (world: World) => void (page = await mountInTest(become(world)));
const now = (world: World) => page.render(become(world));
const pass = (ms: number) => act(async () => jest.advanceTimersByTime(ms));
const press = async (label: string) => {
  expect(page.text()).toContain(label);
  const button = buttons.get(label);
  if (!button?.disabled) await act(async () => button?.onClick());
};
const refuseWith = (error: unknown) => async () => {
  throw error;
};

beforeAll(() => {
  active = true;
});
beforeEach(() => {
  jest.useFakeTimers();
  user = null;
  connection = ONLINE;
  answer = async () => {};
  signOut = async () => {};
  asked = [];
  buttons.clear();
});
afterEach(async () => {
  await page.unmount();
  jest.useRealTimers();
});
afterAll(() => {
  active = false;
});

describe("joining", () => {
  test("someone who makes their account here joins without pressing Accept", async () => {
    await open({ preview: invite("signed_out") });
    expect(page.text()).toContain("THE FORM");
    await act(async () => form?.onCreated?.(DEE.id));
    await now({ user: DEE, preview: invite("confirming") });
    expect(page.text()).toContain("Joining Acme Kitchens");
    expect(asked).toEqual([]);

    await now({ preview: invite("invited") });
    expect(asked).toEqual([["accept", { token: "tok" }], ["replace", "/"]]);
  });

  test("only the link from the email makes an account without a code", async () => {
    await open({ preview: invite("signed_out", { emailProven: false }) });
    expect(form?.makeAccount).toBeUndefined();
    await now({ preview: invite("signed_out", { emailProven: true }) });
    expect(form?.makeAccount).toBeDefined();
  });

  test("someone who signs in here is asked first", async () => {
    await open({ preview: invite("signed_out") });
    await now({ user: DEE, preview: invite("invited") });
    expect(asked).toEqual([]);
    await press("Accept invite");
    expect(asked).toEqual([["accept", { token: "tok" }], ["replace", "/"]]);
    expect(page.text()).toContain("Joining Acme Kitchens");
  });

  test("the invite turning up as used before the answer does changes nothing", async () => {
    await open({ user: DEE, preview: invite("invited") });
    let arrive = () => {};
    answer = () => new Promise((resolve) => (arrive = resolve));
    await press("Accept invite");
    await now({ preview: invite("invited", { status: "used" }) });
    expect(page.text()).toContain("Joining Acme Kitchens");
    expect(page.text()).not.toContain("already used");
    await act(async () => arrive());
    expect(asked).toEqual([["accept", { token: "tok" }], ["replace", "/"]]);
  });

  test("a refusal is explained, and nobody is sent on", async () => {
    await open({ user: DEE, preview: invite("invited") });
    answer = refuseWith({ data: { code: "EMAIL_SEAT_TAKEN" } });
    await press("Accept invite");
    expect(page.text()).toContain("This email already has a seat");
    expect(asked).toEqual([["accept", { token: "tok" }]]);
  });

  test("when it fails for a new person they can press Accept themselves", async () => {
    answer = refuseWith(new Error("Server Error"));
    await open({ preview: invite("signed_out") });
    await act(async () => form?.onCreated?.(DEE.id));
    await now({ user: DEE, preview: invite("invited") });
    expect(page.text()).toContain("Couldn't accept. Try again.");

    answer = async () => {};
    asked = [];
    await press("Accept invite");
    expect(asked).toEqual([["accept", { token: "tok" }], ["replace", "/"]]);
  });
});

describe("the focus", () => {
  test("goes along to each new button, once something here has had it", async () => {
    await open({ preview: invite("signed_out") });
    await page.focus("THE FORM");
    await act(async () => form?.onCreated?.(DEE.id));
    await now({ user: DEE, preview: invite("confirming") });
    expect(page.focused()).toBe("Joining");

    answer = refuseWith({ data: { code: "ALREADY_IN_WORKSPACE" } });
    await now({ preview: invite("invited") });
    expect(page.focused()).toBe("Open FES AI");
  });

  test("is left alone on a page that was only opened", async () => {
    await open({ user: DEE, preview: invite("confirming") });
    await now({ preview: invite("invited") });
    expect(page.text()).toContain("Accept invite");
    expect(page.focused()).toBe(null);
  });
});

describe("waiting for the server to hear about their email", () => {
  test("after a while it says what is slow, and Retry loads the page again", async () => {
    await open({ user: DEE, preview: invite("confirming") });
    await pass(7_999);
    expect(page.text()).not.toContain("Still confirming your email");
    await pass(1);
    expect(page.text()).toContain("Still confirming your email");

    const reload = jest.fn();
    Object.assign(globalThis, { location: { reload } });
    await press("Retry");
    expect(reload).toHaveBeenCalledTimes(1);
  });

  test("asks for their address once when it doesn't come by itself, and not while they're offline", async () => {
    const realFetch = globalThis.fetch;
    const requests: unknown[] = [];
    globalThis.fetch = (async (input: string) => {
      requests.push(input);
      return new Response(null, { status: 204 });
    }) as unknown as typeof fetch;
    try {
      await open({ user: DEE, preview: invite("confirming"), connection: OFFLINE });
      await pass(2_000);
      await pass(10_000);
      expect(requests).toEqual([]);
      await now({ connection: { ...ONLINE, connectionCount: 2 } });
      await pass(2_999);
      expect(requests).toEqual([]);
      await pass(1);
      expect(requests).toEqual(["/api/confirm-email"]);
      await pass(60_000);
      await now({ preview: invite("invited") });
      expect(page.text()).toContain("Accept invite");
      expect(requests).toHaveLength(1);
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  test("time without a connection doesn't count, and they still join by themselves", async () => {
    await open({ preview: invite("signed_out") });
    await act(async () => form?.onCreated?.(DEE.id));
    await now({ user: DEE, preview: invite("confirming"), connection: OFFLINE });
    await pass(2_000);
    await pass(60_000);
    expect(page.text()).toContain("You're offline. You'll join as soon as you're back online.");
    expect(page.text()).not.toContain("Still confirming your email");

    await now({ connection: { ...ONLINE, connectionCount: 2 } });
    await pass(7_999);
    expect(page.text()).toContain("Joining Acme Kitchens");
    await now({ preview: invite("invited") });
    expect(asked).toEqual([["accept", { token: "tok" }], ["replace", "/"]]);
  });

  test("someone who signed in is told Accept waits for the connection, slow or not", async () => {
    await open({ user: DEE, preview: invite("confirming") });
    await pass(8_000);
    expect(page.text()).toContain("Still confirming your email");
    await now({ connection: OFFLINE });
    await pass(2_000);
    expect(page.text()).toContain("You're offline. You can accept once you're back online.");
    expect(page.text()).not.toContain("Still confirming your email");
  });

  test("an invite that can't load because the connection is gone says so", async () => {
    await open({ preview: undefined, connection: OFFLINE });
    await pass(2_000);
    expect(page.text()).toContain("Couldn't load this invite");
  });
});

describe("switching accounts", () => {
  test("a sign-out that fails says they're still signed in, and Retry tries it again", async () => {
    const world = { user: DEE, preview: invite("other", { email: "sam@acme.test" }) };
    page = await mountInTest(<OnePersonPerPage>{become(world)}</OnePersonPerPage>);
    Object.assign(location, { replace: (to: string) => void asked.push(["open", to]) });
    /* Clerk takes the person off the page before it knows. */
    signOut = async () => {
      user = undefined;
      throw new Error("Clerk is down");
    };
    await press("Switch account");
    expect(page.text()).toContain("Couldn't sign you out");
    expect(page.text()).toContain("You're still signed in. Check your connection and try again.");

    signOut = async () => {};
    await press("Retry");
    expect(page.text()).not.toContain("Couldn't sign you out");
    expect(asked).toEqual([["signOut"], ["signOut"], ["open", "/invite/tok"]]);
  });

  test("what went wrong for one account isn't held against the next", async () => {
    await open({ user: DEE, preview: invite("invited") });
    answer = refuseWith({ data: { code: "ALREADY_IN_WORKSPACE" } });
    await press("Accept invite");
    expect(page.text()).toContain("You're already in another workspace");
    await now({ user: { ...DEE, id: "user_sam" } });
    expect(page.text()).toContain("Accept invite");
    expect(page.text()).not.toContain("You're already in another workspace");
  });
});

test("a used invite opens the sign-in dialog, and after that the app", async () => {
  await open({ preview: invite("signed_out", { status: "used" }) });
  expect(page.text()).not.toContain("THE DIALOG");
  await press("Sign in");
  expect(page.text()).toContain("THE DIALOG");

  await now({ user: DEE });
  await press("Open FES AI");
  expect(asked).toEqual([["push", "/"]]);
});
