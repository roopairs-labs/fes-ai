// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, jest, mock, test } from "bun:test";
import { act, isValidElement, type ComponentProps, type ReactNode } from "react";
import { getFunctionName } from "convex/server";
import { renderToStaticMarkup } from "react-dom/server";

import { FIRST_MESSAGE_MS, STILL_CONFIRMING } from "@/lib/confirm-email";
import { OFFLINE_HINT_DELAY_MS } from "@/lib/connection-hint";
import { storageInTest } from "@/lib/storage-in-test";
import { ME_TIMEOUT_MS, type AccessMe, type OpenInvite } from "@/lib/team-access";
import { useSignOut } from "@/lib/team-context";
import { mountInTest } from "./mount-in-test";

/* The gate as someone without a seat sees it. The gate and its screens run
   for real; only the Convex and Clerk hooks are stood in for, and only while
   this file's tests run. */

const EMAIL = "dana@acme.test";

let active = false;
let me: AccessMe | undefined;
/** What our server says is switched on. */
let features: { inviteEmail: boolean } | undefined;
/** What the screen asked Clerk or our server to do. */
let asked: unknown[][] = [];
/** How our server answers what it is asked. */
let reply: () => Promise<unknown> = async () => undefined;
/** How Clerk answers a sign-out. */
let signOutReply: () => Promise<void> = async () => undefined;
/** Whether our server can be reached. */
let connected = true;
/** Where Clerk is with them. It takes someone off the page before its server
 *  has answered a sign-out. */
let session: "signed in" | "signing out" | "signed out" = "signed in";
const CLERK_SAYS = {
  "signed in": { isLoaded: true, isSignedIn: true, userId: "u1" },
  "signing out": { isLoaded: false, isSignedIn: undefined, userId: undefined },
  "signed out": { isLoaded: true, isSignedIn: false, userId: null },
};
/** What each button on the last screen does. */
let presses = new Map<string, () => void>();

const convex = { ...(await import("convex/react")) };
mock.module("convex/react", () => ({
  ...convex,
  useConvexAuth: () =>
    active
      ? { isLoading: session === "signing out", isAuthenticated: session === "signed in" }
      : convex.useConvexAuth(),
  useMutation: (ref: unknown) => {
    if (!active) return convex.useMutation(ref as never);
    return (args: unknown) => {
      asked.push([getFunctionName(ref as never), args]);
      return reply();
    };
  },
  useQueries: (requests: unknown) => (active ? { me, features } : convex.useQueries(requests as never)),
  useConvexConnectionState: () =>
    active
      ? { isWebSocketConnected: connected, hasEverConnected: true, connectionCount: 1 }
      : convex.useConvexConnectionState(),
}));
const clerk = { ...(await import("@clerk/nextjs")) };
const clerkInTests = {
  openUserProfile: (...args: unknown[]) => void asked.push(["openUserProfile", ...args]),
  /** Once what it was given is done, it asks for the page again. */
  signOut: async (leave: () => unknown) => {
    asked.push(["signOut"]);
    await signOutReply();
    await leave();
    asked.push(["refresh"]);
  },
};
mock.module("@clerk/nextjs", () => ({
  ...clerk,
  useAuth: () => (active ? CLERK_SAYS[session] : clerk.useAuth()),
  useClerk: () => (active ? clerkInTests : clerk.useClerk()),
  useUser: () => {
    if (!active) return clerk.useUser();
    const user = { id: "u1", fullName: "Dana Ortiz", primaryEmailAddress: { emailAddress: EMAIL } };
    return { isLoaded: true, isSignedIn: true, user };
  },
}));
const label = (content: ReactNode): string =>
  isValidElement<{ children: ReactNode }>(content) ? label(content.props.children) : String(content);
const ui = { ...(await import("@/components/ui/button")) };
mock.module("@/components/ui/button", () => ({
  ...ui,
  Button: (props: ComponentProps<typeof ui.Button>) => {
    if (active) presses.set(props["aria-label"] ?? label(props.children), props.onClick as () => void);
    return <ui.Button {...props} />;
  },
}));

const { AccessGate, ShareAccessGate } = await import("./access-gate-connected");
const { OnePersonPerPage } = await import("@/components/one-person-per-page");
const { Button } = await import("@/components/ui/button");

/** Lets this much time go by, once a test has stopped the clock. */
const pass = (ms: number) => act(async () => jest.advanceTimersByTime(ms));
const words = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ").trim();
const noSeat: AccessMe = { signedIn: true, mode: "invite_only", member: null, pendingRequest: null };
/** Someone whose request was refused, and what they read. */
const turnedDown = (createdAt: number) => ({ pendingRequest: { status: "denied", createdAt } });
const TURNED_DOWN =
  "Your request wasn't approved If your company already uses FES AI, ask its admin for an invite. If something has changed, you can ask again. Ask again";
const acme: OpenInvite = {
  inviteId: "acme",
  workspaceName: "Acme Kitchens",
  inviterName: "Priya Shah",
  role: "member",
  expiresAt: 2,
};
const seat = { workspaceId: "w1", workspaceName: "Acme Kitchens", role: "member" as const, email: EMAIL };

function gate(answer: Partial<AccessMe>) {
  me = { ...noSeat, ...answer };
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

/** The gate on a page that stays open: it can be pressed, and the server can
 *  send a new answer. */
async function visit(first: Partial<AccessMe> | undefined, address = "/", inside: ReactNode = "CHAT APP") {
  const app = (pathname = address) => (
    <OnePersonPerPage>
      {address.startsWith("/share/") ? (
        <ShareAccessGate>SHARED CHAT</ShareAccessGate>
      ) : (
        <AccessGate pathname={pathname}>{inside}</AccessGate>
      )}
    </OnePersonPerPage>
  );
  me = first && { ...noSeat, ...first };
  session = "signed in";
  asked = [];
  reply = async () => undefined;
  presses = new Map();
  const page = await mountInTest(app(), address);
  Object.assign(location, {
    reload: () => void asked.push(["reload"]),
    replace: (address: string) => void asked.push(["open", address]),
  });
  return {
    ...page,
    /** The next answer about who this is. */
    async hear(next: Partial<AccessMe>) {
      me = { ...noSeat, ...next };
      await page.render(app());
    },
    /** Clerk is asking its server to sign them out. Our server's last answer
     *  about them stays. */
    async signingOut() {
      session = "signing out";
      presses.clear();
      await page.render(app());
    },
    /** Clerk has signed them out and moved to the front page. Our server hasn't
     *  heard of it yet. */
    async signedOut() {
      session = "signed out";
      history.replaceState(null, "", "/");
      await page.render(app("/"));
    },
    /** The connection to our server drops or comes back. */
    async connection(up: boolean) {
      connected = up;
      await page.render(app());
    },
    async press(name: string) {
      expect(page.text()).toContain(name);
      await act(async () => presses.get(name)?.());
    },
  };
}

let saved: ReturnType<typeof storageInTest>;
beforeAll(() => {
  active = true;
  saved = storageInTest();
});
afterAll(() => {
  active = false;
  saved.restore();
});

describe("the account line", () => {
  for (const [status, heading] of [
    [null, "Request access"],
    ["pending", "Request received"],
    ["denied", "Your request wasn't approved"],
  ] as const) {
    test(`"${heading}" ends with who is signed in, their account and the only way out`, () => {
      const screen = gate({ pendingRequest: status && { status, createdAt: 1 } });
      expect(screen.heading).toBe(heading);
      expect(screen.text).toEndWith(`Signed in as ${EMAIL} Account Sign out`);
      expect(screen.buttons.filter((label) => label === "Sign out")).toHaveLength(1);
    });
  }

  test("Account opens Clerk's account window, and Sign out ends on the front page", async () => {
    const page = await visit({});
    await page.press("Account");
    expect(asked).toEqual([["openUserProfile"]]);
    await page.press("Sign out");
    expect(asked).toEqual([["openUserProfile"], ["signOut"], ["open", "/"]]);
    await page.unmount();
  });

  test("a signed-out visitor doesn't get one", () => {
    expect(gate({ signedIn: false }).text).not.toContain("Signed in as");
  });
});

describe("a sign-out Clerk refuses", () => {
  const REFUSED =
    "Couldn't sign you out You're still signed in. Check your connection and try again. Retry Stay signed in";
  const LogOut = () => <Button onClick={useSignOut()}>Log out</Button>;
  let refuse: () => Promise<void>;
  beforeEach(() => {
    signOutReply = () =>
      new Promise((_, reject) => (refuse = () => act(async () => reject(new Error("Clerk: Network error")))));
  });
  afterEach(() => {
    signOutReply = async () => undefined;
    jest.useRealTimers();
  });

  test("says so at once, though the line is already gone, and Retry asks Clerk again", async () => {
    const page = await visit({});
    await page.press("Sign out");
    await page.signingOut();
    expect(page.text()).toBe("");
    await refuse();
    expect(page.text()).toBe(REFUSED);

    await page.press("Retry");
    expect(asked).toEqual([["signOut"], ["signOut"]]);
    expect(page.text()).toBe("");
    await refuse();
    expect(page.text()).toBe(REFUSED);

    signOutReply = async () => undefined;
    await page.press("Retry");
    expect(asked.slice(2)).toEqual([["signOut"], ["open", "/"]]);
    await page.unmount();
  });

  test("says so for a button inside the app too, and Retry asks Clerk again", async () => {
    const page = await visit({ member: seat }, "/thread/t1", <LogOut />);
    await page.press("Log out");
    await page.signingOut();
    expect(page.text()).toBe("");
    await refuse();
    expect(page.text()).toBe(REFUSED);

    await page.press("Retry");
    expect(asked).toEqual([["signOut"], ["signOut"]]);
    await page.unmount();
  });

  test("Stay signed in loads the page again, where they were", async () => {
    const page = await visit({ member: seat }, "/thread/t1", <LogOut />);
    await page.press("Log out");
    await page.signingOut();
    await refuse();
    await page.press("Stay signed in");
    expect(asked).toEqual([["signOut"], ["reload"]]);
    expect(page.address()).toBe("/thread/t1");
    await page.unmount();
  });

  test("Retry waits its own time, however long the refusal stood there", async () => {
    jest.useFakeTimers();
    const page = await visit({});
    await page.press("Sign out");
    await page.signingOut();
    await refuse();
    await pass(ME_TIMEOUT_MS * 2);
    expect(page.text()).toBe(REFUSED);

    await page.press("Retry");
    await pass(ME_TIMEOUT_MS - 1);
    expect(page.text()).toBe("");
    await pass(1);
    expect(page.text()).toContain("Couldn't check your access");
    await page.unmount();
  });
});

describe("signing out before our server has heard of it", () => {
  for (const [from, answer] of [
    ["the request form", {}],
    ["the app", { member: seat }],
  ] as const) {
    test(`from ${from}, shows the front page at once and stays there`, async () => {
      const page = await visit(answer, "/request-access");
      await page.signedOut();
      expect(page.text()).toContain("Request beta access");
      expect(page.address()).toBe("/");

      await page.hear({ signedIn: false });
      expect(page.text()).toContain("Request beta access");
      expect(page.address()).toBe("/");
      await page.unmount();
    });
  }
});

describe("someone who asks for access", () => {
  const waiting = { pendingRequest: { status: "pending", createdAt: 1 } };

  test("is on the word that it was received once the form is gone", async () => {
    const page = await visit({});
    await page.submit("Request access");
    await page.hear(waiting);
    expect(page.text()).toStartWith("Request received");
    expect(page.focused()).toBe("Request received");
    await page.unmount();
  });

  test("hears about an email only once our server says that approvals are emailed", () => {
    expect(gate(waiting).text).not.toContain("email you");
    features = { inviteEmail: false };
    expect(gate(waiting).text).not.toContain("email you");
    features = { inviteEmail: true };
    expect(gate(waiting).text).toContain("If we approve your beta request, we'll email you an invite.");
    features = undefined;
  });

  test("and comes back later keeps the focus where the page put it", async () => {
    const page = await visit(waiting);
    expect(page.text()).toStartWith("Request received");
    expect(page.focused()).toBeNull();
    await page.unmount();
  });
});

describe("someone who was turned down", () => {
  test("can ask again, and hears the next answer even if it is no again", async () => {
    const page = await visit(turnedDown(1));
    expect(page.text()).toStartWith(TURNED_DOWN);

    await page.press("Ask again");
    expect(page.text()).toStartWith("Request access");
    expect(page.focused()).toBe("Request access");
    await page.submit("Request access");
    expect(asked).toEqual([["membership/access:requestAccess", { name: "Dana Ortiz" }]]);

    await page.hear({ pendingRequest: { status: "pending", createdAt: 2 } });
    expect(page.text()).toStartWith("Request received");
    await page.hear(turnedDown(2));
    expect(page.text()).toStartWith(TURNED_DOWN);
    await page.unmount();
  });

  test("who has asked too often today reads it in the form", async () => {
    const page = await visit(turnedDown(1));
    await page.press("Ask again");
    reply = () => Promise.reject({ data: { message: "You have sent several requests today. Try again tomorrow." } });
    await page.submit("Request access");
    expect(page.text()).toStartWith("Request access");
    expect(page.text()).toContain("You have sent several requests today. Try again tomorrow.");
    await page.unmount();
  });
});

describe("someone with an open invite", () => {
  const bay: OpenInvite = { ...acme, inviteId: "bay", workspaceName: "Bay Foods", inviterName: null, role: "admin" };

  test("is offered it where they are, and lands there with one press", async () => {
    const page = await visit({ email: EMAIL, invites: [acme] }, "/thread/t1?from=mail");
    expect(page.text()).toStartWith("Join Acme Kitchens Priya Shah invited you to join as a member. Join Acme Kitchens");
    expect(page.text()).toEndWith(`Signed in as ${EMAIL} Account Sign out`);

    await page.press("Join Acme Kitchens");
    expect(asked).toEqual([["membership/invites:accept", { inviteId: "acme" }]]);
    expect(page.text()).toContain("Joining");

    await page.hear({ email: EMAIL, member: seat, invites: [] });
    expect(page.text()).toBe("CHAT APP");
    expect(page.address()).toBe("/thread/t1?from=mail");
    await page.unmount();
  });

  test("with several, joins the one they pick", async () => {
    const page = await visit({ email: EMAIL, invites: [acme, bay] });
    await page.press("Request access instead");
    await page.press("Back to your invites");
    await page.press("Join Bay Foods");
    expect(asked).toEqual([["membership/invites:accept", { inviteId: "bay" }]]);
    await page.unmount();
  });

  test("hears why a join was refused, and can press again", async () => {
    const page = await visit({ email: EMAIL, invites: [acme] });
    reply = () => Promise.reject({ data: { message: "This invite has expired. Ask for a new one." } });
    await page.press("Join Acme Kitchens");
    expect(page.text()).toContain("Couldn't join Acme Kitchens. This invite has expired. Ask for a new one.");
    expect(page.text()).not.toContain("Joining");

    reply = () => Promise.reject(new Error("[CONVEX M(membership/invites:accept)] Server Error"));
    await page.press("Join Acme Kitchens");
    expect(page.text()).toContain("Couldn't join Acme Kitchens. Try again. ");
    await page.press("Request access instead");
    expect(page.text()).not.toContain("Couldn't join");
    await page.press("Back to your invite");

    reply = async () => undefined;
    await page.press("Join Acme Kitchens");
    expect(page.text()).not.toContain("Couldn't join");
    expect(asked).toHaveLength(3);
    await page.unmount();
  });

  test("still hears it when the refusal is that the invite is gone", async () => {
    const page = await visit({ email: EMAIL, invites: [acme] }, "/request-access");
    reply = () => Promise.reject({ data: { message: "This invite was withdrawn." } });
    await page.press("Join Acme Kitchens");
    await page.hear({ email: EMAIL, invites: [] });
    expect(page.text()).toStartWith("Request access");
    expect(page.text()).toContain("Couldn't join Acme Kitchens. This invite was withdrawn.");
    await page.unmount();
  });

  test("can ask for access instead, and comes back to the invite and the address they left", async () => {
    const page = await visit({ email: EMAIL, invites: [acme] }, "/thread/t1#latest");
    await page.press("Request access instead");
    expect(page.text()).toStartWith("Request access");
    expect(page.text()).not.toContain("Join Acme Kitchens");
    expect(page.address()).toBe("/request-access");

    await page.press("Back to your invite");
    expect(page.text()).toStartWith("Join Acme Kitchens");
    expect(page.address()).toBe("/thread/t1#latest");
    await page.unmount();
  });

  test("who already asked for access can see that request", async () => {
    const page = await visit({ email: EMAIL, invites: [acme], pendingRequest: { status: "pending", createdAt: 1 } });
    expect(page.text()).toStartWith("Join Acme Kitchens");
    await page.press("See your access request");
    expect(page.text()).toStartWith("Request received");
    await page.unmount();
  });

  test("who was turned down before can still ask again, and comes back to the invite", async () => {
    const page = await visit({ email: EMAIL, invites: [acme], ...turnedDown(1) });
    expect(page.text()).toStartWith("Join Acme Kitchens");
    await page.press("See your access request");
    expect(page.text()).toStartWith(`${TURNED_DOWN} Back to your invite`);
    await page.press("Ask again");
    expect(page.text()).toStartWith("Request access");
    await page.press("Back to your invite");
    expect(page.text()).toStartWith("Join Acme Kitchens");
    await page.unmount();
  });

  test("on a shared link stays at its address, and reads the chat once they've joined", async () => {
    const page = await visit({ email: EMAIL, invites: [acme] }, "/share/s1");
    await page.press("Request access instead");
    expect(page.address()).toBe("/share/s1");
    await page.press("Back to your invite");
    await page.press("Join Acme Kitchens");
    await page.hear({ email: EMAIL, member: seat, invites: [] });
    expect(page.text()).toBe("SHARED CHAT");
    expect(page.address()).toBe("/share/s1");
    await page.unmount();
  });
});

describe("someone we approved", () => {
  const diner: OpenInvite = {
    ...acme,
    inviteId: "diner",
    workspaceName: "Dana's Diner",
    inviterName: "Pat Lee",
    role: "owner",
  };
  const waiting = { email: EMAIL, pendingRequest: { status: "pending", createdAt: 1 } };
  const approved = { email: EMAIL, invites: [diner], pendingRequest: { status: "invited", createdAt: 1 } };
  const over = { email: EMAIL, pendingRequest: { status: "invite_ended", createdAt: 1 } };
  const OVER =
    "Your invite can't be used any more It ran out, was cancelled, or went to an email you've changed since. You can ask for a new one without filling in the form again. Ask for a new invite";

  test("goes from waiting to joining with one press, and never back to the form", async () => {
    const page = await visit(waiting, "/request-access");
    expect(page.text()).toStartWith("Request received");

    await page.hear(approved);
    expect(page.text()).toBe(
      `Join Dana's Diner Pat Lee invited you to join as an owner. Join Dana's Diner Signed in as ${EMAIL} Account Sign out`,
    );
    await page.press("Join Dana's Diner");
    expect(asked).toEqual([["membership/invites:accept", { inviteId: "diner" }]]);

    await page.hear({ email: EMAIL, member: { ...seat, role: "owner" }, invites: [] });
    expect(page.text()).toBe("CHAT APP");
    expect(page.address()).toBe("/");
    await page.unmount();
  });

  test("sees that invite even after passing on a teammate's to ask us", async () => {
    const page = await visit({ email: EMAIL, invites: [acme] });
    await page.press("Request access instead");
    await page.hear({ ...waiting, invites: [acme] });
    expect(page.text()).toStartWith("Request received");

    await page.hear({ ...approved, invites: [diner, acme] });
    expect(page.text()).toStartWith("Choose a workspace");
    expect(page.text()).toContain("Dana's Diner Pat Lee invited you to join as an owner.");
    expect(page.text()).not.toContain("request");
    await page.unmount();
  });

  test("and whose invite no longer works asks for another with one press", async () => {
    const page = await visit(over);
    expect(page.text()).toBe(`${OVER} Signed in as ${EMAIL} Account Sign out`);
    await page.press("Ask for a new invite");
    expect(asked).toEqual([["membership/access:askAgain", {}]]);
    await page.hear(waiting);
    expect(page.text()).toStartWith("Request received");
    await page.unmount();
  });

  test("hears why asking for another failed, and can press again", async () => {
    const page = await visit(over);
    reply = () => Promise.reject(new Error("[CONVEX M(membership/access:askAgain)] Server Error"));
    await page.press("Ask for a new invite");
    expect(page.text()).toStartWith(`${OVER} Couldn't send that. Try again.`);

    reply = async () => null;
    await page.press("Ask for a new invite");
    expect(page.text()).not.toContain("Couldn't send that");
    expect(asked).toHaveLength(2);
    await page.unmount();
  });

  test("can still ask for another when a teammate's invite is all they're offered", async () => {
    const page = await visit({ ...over, invites: [acme] });
    expect(page.text()).toStartWith("Join Acme Kitchens");
    await page.press("See your access request");
    expect(page.text()).toStartWith(`${OVER} Back to your invite`);
    await page.unmount();
  });
});

describe("someone whose access ended", () => {
  const endedSeat = { workspaceName: "Acme Kitchens", endedAt: 5 };
  const ENDED = "You're no longer in Acme Kitchens Ask someone there for a new invite, or request access below.";

  test("is told so where they are, and can ask for access or come back", async () => {
    const page = await visit({ email: EMAIL, endedSeat }, "/thread/t1#latest");
    expect(page.text()).toBe(`${ENDED} Request access instead Signed in as ${EMAIL} Account Sign out`);
    expect(page.address()).toBe("/thread/t1#latest");

    await page.press("Request access instead");
    expect(page.text()).toStartWith("Request access");
    expect(page.address()).toBe("/request-access");
    await page.press("Back");
    expect(page.text()).toStartWith(ENDED);
    expect(page.address()).toBe("/thread/t1#latest");

    await page.press("Request access instead");
    await page.submit("Request access");
    expect(asked).toEqual([["membership/access:requestAccess", { name: "Dana Ortiz" }]]);
    await page.hear({ email: EMAIL, endedSeat: null, pendingRequest: { status: "pending", createdAt: 6 } });
    expect(page.text()).toStartWith("Request received");
    expect(page.text()).not.toContain("Back");
    await page.unmount();
  });

  test("sees a new invite at once, even with the request form open, and keeps their address", async () => {
    const page = await visit({ email: EMAIL, endedSeat }, "/team");
    await page.press("Request access instead");
    await page.hear({ email: EMAIL, endedSeat, invites: [acme] });
    expect(page.text()).toStartWith("Join Acme Kitchens");

    await page.press("Request access instead");
    expect(page.text()).toStartWith("Request access");
    expect(page.address()).toBe("/request-access");
    await page.press("Back to your invite");
    expect(page.text()).toStartWith("Join Acme Kitchens");
    expect(page.address()).toBe("/team");

    await page.hear({ email: EMAIL, endedSeat });
    expect(page.text()).toStartWith(ENDED);
    await page.unmount();
  });

  for (const status of ["denied", "approved"]) {
    test(`isn't told again about a request that was ${status} before they had the seat`, async () => {
      const page = await visit({ email: EMAIL, endedSeat, pendingRequest: { status, createdAt: 1 } });
      await page.press("Request access instead");
      expect(page.text()).toStartWith("Request access FES AI is in private beta.");
      await page.unmount();
    });
  }

  test("on a shared link stays at its address", async () => {
    const page = await visit({ email: EMAIL, endedSeat }, "/share/s1");
    expect(page.text()).toStartWith(ENDED);
    await page.press("Request access instead");
    expect(page.address()).toBe("/share/s1");
    await page.press("Back");
    expect(page.text()).toStartWith(ENDED);
    await page.unmount();
  });
});

describe("waiting", () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  test("a request sent with no connection says it will go through later", async () => {
    const page = await visit({});
    await page.connection(false);
    await pass(OFFLINE_HINT_DELAY_MS);
    expect(page.text()).not.toContain("You're offline");

    reply = () => new Promise(() => {});
    await page.submit("Request access");
    expect(page.text()).toContain("Sending You're offline. Your request will go through when you're back online.");
    await page.connection(true);
    expect(page.text()).toContain("Sending");
    expect(page.text()).not.toContain("You're offline");
    await page.unmount();
  });

  test("asking for another invite with no connection says it will go through later", async () => {
    const page = await visit({ email: EMAIL, pendingRequest: { status: "invite_ended", createdAt: 1 } });
    await page.connection(false);
    await pass(OFFLINE_HINT_DELAY_MS);
    expect(page.text()).not.toContain("You're offline");

    reply = () => new Promise(() => {});
    await page.press("Ask for a new invite");
    expect(page.text()).toContain("Sending You're offline. Your request will go through when you're back online.");
    await page.connection(true);
    expect(page.text()).not.toContain("You're offline");
    await page.unmount();
  });

  test("joining with no connection says it will happen later", async () => {
    const page = await visit({ email: EMAIL, invites: [acme] });
    await page.connection(false);
    await pass(OFFLINE_HINT_DELAY_MS);
    expect(page.text()).not.toContain("You're offline");

    reply = () => new Promise(() => {});
    await page.press("Join Acme Kitchens");
    expect(page.text()).toContain("Joining You're offline. You'll join as soon as you're back online.");
    await page.connection(true);
    expect(page.text()).toContain("Joining");
    expect(page.text()).not.toContain("You're offline");
    await page.unmount();
  });

  test("signing out after a while on the page waits its own time before the error", async () => {
    const page = await visit({ pendingRequest: { status: "pending", createdAt: 1 } }, "/request-access");
    await pass(ME_TIMEOUT_MS * 2);
    expect(page.text()).toContain("Request received");

    await page.signingOut();
    await pass(ME_TIMEOUT_MS - 1);
    expect(page.text()).toBe("");
    await pass(1);
    expect(page.text()).toContain("Couldn't check your access");
    await page.unmount();
  });

  test("signing out waits its own time too when their address was never confirmed", async () => {
    const page = await visit({ email: null, invites: [] });
    await pass(ME_TIMEOUT_MS * 2);
    expect(page.text()).toStartWith("Request access");

    await page.signingOut();
    expect(page.text()).toBe("");
    /* Not for a single frame either: the last wait had run out. */
    expect(presses.has("Retry")).toBe(false);
    await pass(ME_TIMEOUT_MS - 1);
    expect(page.text()).toBe("");
    await pass(1);
    expect(page.text()).toContain("Couldn't check your access");
    await page.unmount();
  });

  test("signing out waits its own time too when our server's first answer came too late", async () => {
    const page = await visit(undefined);
    await pass(ME_TIMEOUT_MS);
    expect(page.text()).toContain("Couldn't check your access");
    await page.hear({});
    expect(page.text()).toStartWith("Request access");

    await page.signingOut();
    expect(page.text()).toBe("");
    expect(presses.has("Retry")).toBe(false);
    await page.unmount();
  });

  test("someone who just signed up isn't asked anything until their address is confirmed", async () => {
    const page = await visit({ email: null, invites: [] });
    await pass(ME_TIMEOUT_MS - 1);
    expect(page.text()).toBe("");
    await page.hear({ email: EMAIL, invites: [] });
    expect(page.text()).toStartWith("Request access");
    await page.unmount();
  });

  test("an address that is never confirmed still gets the form, and a way to their account", async () => {
    const page = await visit({ email: null, invites: [] });
    await pass(ME_TIMEOUT_MS);
    expect(page.text()).toStartWith("Request access");
    expect(page.text()).toEndWith("Account Sign out");
    await page.unmount();
  });

  describe("for an address our server never heard about", () => {
    const realFetch = globalThis.fetch;
    let requests: unknown[] = [];
    beforeEach(() => {
      requests = [];
      globalThis.fetch = (async (input: string) => {
        requests.push(input);
        return new Response(null, { status: 204 });
      }) as unknown as typeof fetch;
    });
    afterEach(() => {
      globalThis.fetch = realFetch;
    });

    test("asks once, after giving Clerk's own message a moment", async () => {
      const page = await visit({ email: null, invites: [] });
      await pass(FIRST_MESSAGE_MS - 1);
      expect(requests).toEqual([]);
      await pass(1);
      expect(requests).toEqual(["/api/confirm-email"]);
      await page.hear({ email: null, invites: [] });
      await pass(ME_TIMEOUT_MS);
      expect(requests).toHaveLength(1);
      await page.unmount();
    });

    test("doesn't ask when the address comes in time, for someone who left, or for anyone who needs none", async () => {
      const inTime = await visit({ email: null, invites: [] });
      await pass(FIRST_MESSAGE_MS - 1);
      await inTime.hear({ email: EMAIL, invites: [] });
      await pass(ME_TIMEOUT_MS);
      await inTime.unmount();

      const left = await visit({ email: null, invites: [] });
      await left.unmount();
      await pass(ME_TIMEOUT_MS);

      for (const other of [{ email: null, member: seat }, { email: null, mode: "public" as const }, {}]) {
        const page = await visit(other);
        await pass(ME_TIMEOUT_MS);
        await page.unmount();
      }
      expect(requests).toEqual([]);
    });

    test("a request sent before it is there goes through by itself once it is", async () => {
      const page = await visit({ email: null, invites: [] });
      await pass(ME_TIMEOUT_MS);
      let refusals = 1;
      reply = async () => {
        if (refusals-- > 0) throw { data: { code: "EMAIL_NOT_CONFIRMED", message: "From our server." } };
      };
      await page.submit("Request access");
      expect(page.text()).toContain("Sending");
      await pass(1_000);
      expect(page.text()).not.toContain("Sending");
      expect(page.text()).not.toContain("From our server.");
      expect(asked).toEqual([
        ["membership/access:requestAccess", { name: "Dana Ortiz" }],
        ["membership/access:requestAccess", { name: "Dana Ortiz" }],
      ]);
      await page.unmount();
    });

    test("and one that can't go through says what to do", async () => {
      const page = await visit({ email: null, invites: [] });
      await pass(ME_TIMEOUT_MS);
      reply = async () => {
        throw { data: { code: "EMAIL_NOT_CONFIRMED", message: "From our server." } };
      };
      await page.submit("Request access");
      await pass(1_000);
      await pass(2_000);
      await pass(4_000);
      expect(page.text()).toContain(STILL_CONFIRMING);
      expect(page.text()).not.toContain("Sending");
      await page.unmount();
    });
  });
});
