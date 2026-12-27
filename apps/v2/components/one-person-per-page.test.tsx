// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, jest, mock, test } from "bun:test";
import { act, useContext, useEffect, type ReactNode } from "react";
import { getFunctionName } from "convex/server";

import { storageInTest } from "@/lib/storage-in-test";
import type { AccessMe } from "@/lib/team-access";
import { SignOutContext } from "@/lib/team-context";
import { mountInTest } from "./team/mount-in-test";

/* One browser and two people. The access gate, the lock dialogs and the app's
   own stores run for real; only Convex and Clerk are stood in for, and only
   while this file's tests run. */

type Person = "dana" | "omar";

let active = false;
/** Who Clerk says is here. Undefined while it asks its server to sign them out. */
let here: Person | null | undefined;
let mode: AccessMe["mode"];
/** How Clerk answers a sign-out. */
let signOutReply: () => Promise<void>;
/** The sign-ins Clerk's server still has, as its script knows them. */
let sessions: Person[];
/** What was asked of Clerk and the browser. */
let asked: unknown[][];
/** What our server was asked to save, and by whom. */
let sent: { by: unknown; name: string }[];

const seat = { workspaceId: "w1", workspaceName: "Acme Kitchens", role: "member" as const, email: "x@acme.test" };
const me = (): AccessMe => ({ signedIn: !!here, mode, member: here ? seat : null, pendingRequest: null });
/** Dana has starred a model and Omar has saved nothing yet. */
const answer = (query: unknown, args: unknown) => {
  if (args === "skip" || !here || getFunctionName(query as never) !== "modelFavorites:get") return undefined;
  return here === "dana" ? ["auto", "acme/danas-model"] : null;
};

/** Whether our server still has to answer something, and who waits for that. */
let busy: boolean;
const waiting = new Set<(state: { hasInflightRequests: boolean }) => void>();
const connection = {
  connectionState: () => ({ hasInflightRequests: busy }),
  subscribeToConnectionState(hear: (state: { hasInflightRequests: boolean }) => void) {
    waiting.add(hear);
    return () => waiting.delete(hear);
  },
};
const convex = { ...(await import("convex/react")) };
mock.module("convex/react", () => ({
  ...convex,
  useConvexAuth: () =>
    active ? { isLoading: here === undefined, isAuthenticated: !!here } : convex.useConvexAuth(),
  useQueries: (requests: Record<string, { query: unknown; args: unknown }>) => {
    if (!active) return convex.useQueries(requests as never);
    if ("me" in requests) return { me: me() };
    return Object.fromEntries(Object.entries(requests).map(([key, { query, args }]) => [key, answer(query, args)]));
  },
  useQuery: (query: never, args: never) => (active ? answer(query, args) : convex.useQuery(query, args)),
  useMutation: (ref: never) =>
    active ? async () => void sent.push({ by: here, name: getFunctionName(ref) }) : convex.useMutation(ref),
  useConvex: () => (active ? connection : convex.useConvex()),
  useConvexConnectionState: () =>
    active
      ? { isWebSocketConnected: true, hasEverConnected: true, connectionCount: 1 }
      : convex.useConvexConnectionState(),
}));
const clerk = { ...(await import("@clerk/nextjs")) };
const clerkInTests = {
  get client() {
    return { signedInSessions: sessions };
  },
  /** Like Clerk's own: with nobody to sign out it does nothing. Otherwise it
   *  calls what it was given, and once that is done it asks for the page again. */
  signOut: async (leave: () => unknown) => {
    asked.push(["signOut"]);
    if (!sessions.length) return;
    await signOutReply();
    await leave();
    asked.push(["refresh"]);
  },
};
mock.module("@clerk/nextjs", () => ({
  ...clerk,
  useAuth: () => (active ? { isLoaded: here !== undefined, isSignedIn: !!here, userId: here } : clerk.useAuth()),
  useClerk: () => (active ? clerkInTests : clerk.useClerk()),
  useUser: () => (active ? { isLoaded: here !== undefined, isSignedIn: !!here, user: null } : clerk.useUser()),
}));

const { AppRouterContext } = await import("next/dist/shared/lib/app-router-context.shared-runtime");
const { PathnameContext } = await import("next/dist/shared/lib/hooks-client-context.shared-runtime");
const { getComposerDraft, setComposerDraft, useComposerDraft } = await import("@/lib/composer-draft");
const { takeComposerPrefill, finishComposerPrefill } = await import("@/lib/composer-prefill");
const { writeCacheWhenIdle } = await import("@/lib/idle-storage");
const { forgetAllKeys, holdKey, keySessionOf, readPlaintext, rememberPlaintext } = await import("@/lib/locked/keyring");
const { readThreadMessageCache, writeThreadMessageCache } = await import("@/lib/message-cache");
const { useModelFavorites } = await import("@/lib/model-favorites");
const { LockDialogs } = await import("./locked/lock-dialogs");
const { OnePersonPerPage } = await import("./one-person-per-page");
const { AccessGate } = await import("./team/access-gate-connected");

/** What a button in the app or on the gate would press. */
let buttons: { signOut: (address: string) => void; stay: () => void };
function Buttons() {
  const context = useContext(SignOutContext);
  useEffect(() => {
    buttons = context;
  });
  return null;
}
function App() {
  useModelFavorites();
  return <p>APP, box: {useComposerDraft() || "empty"}</p>;
}
const router = { push() {}, replace() {}, refresh() {}, back() {}, forward() {}, prefetch() {} };
const inBrowser = (children: ReactNode) => (
  <AppRouterContext.Provider value={router as never}>
    <PathnameContext.Provider value="/">{children}</PathnameContext.Provider>
  </AppRouterContext.Provider>
);
type Owner = (props: { children: ReactNode }) => ReactNode;
const app = (Owner: Owner) =>
  inBrowser(
    <Owner>
      <Buttons />
      <AccessGate pathname="/">
        <App />
        <LockDialogs />
      </AccessGate>
    </Owner>,
  );

let saved: ReturnType<typeof storageInTest>;
let page: Awaited<ReturnType<typeof mountInTest>> | null = null;
let owner: Owner;

const open = async (person: Person | null) => {
  await page?.unmount();
  here = person;
  sessions = person ? [person] : [];
  page = await mountInTest(app(owner));
  Object.assign(location, {
    reload: () => void asked.push(["reload"]),
    replace: (address: string) => void asked.push(["open", address]),
  });
};
/** Clerk says who is here now, on the page that is open. */
const become = async (person: Person | null | undefined) => {
  here = person;
  await page!.render(app(owner));
};
const leaveThings = () =>
  act(async () => {
    saved.local.setItem("integrations-installed", '[{"name":"Dana\'s QuickBooks"}]');
    saved.local.setItem("theme", "dark");
    writeThreadMessageCache("danas-chat", [
      { id: "m1", role: "user", content: "Dana's payroll question", status: "complete", createdAt: 1 } as never,
    ]);
    setComposerDraft("Dana's unsent words");
    holdKey("locked-chat", {} as CryptoKey, "lock-1");
    rememberPlaintext("sealed", "the locked words");
  });
const lockedChat = () => ({ key: keySessionOf("locked-chat"), words: readPlaintext("sealed") });
const LOCKED = { key: null, words: undefined };
const LAST_PERSON = "thread-list:last-user";
/** Long enough for a save that waits for an idle moment. */
const idle = () => new Promise((resolve) => setTimeout(resolve, 250));

beforeAll(() => {
  active = true;
});
beforeEach(() => {
  saved = storageInTest();
  owner = OnePersonPerPage;
  mode = "invite_only";
  signOutReply = async () => {
    sessions = [];
  };
  asked = [];
  sent = [];
  busy = false;
  waiting.clear();
});
afterEach(async () => {
  await page?.unmount();
  page = null;
  forgetAllKeys();
  setComposerDraft("");
  finishComposerPrefill(takeComposerPrefill() ?? "");
  saved.restore();
});
afterAll(() => {
  active = false;
});

for (const each of ["invite_only", "public"] as const) {
  describe(`one page, ${each}`, () => {
    beforeEach(() => {
      mode = each;
    });

    test("a session that ends empties the browser and locks every chat again", async () => {
      await open("dana");
      await leaveThings();
      writeCacheWhenIdle("integrations-installed", () => ["still waiting to be saved"]);
      await become(null);
      await idle();
      expect(saved.local.keys()).toEqual(["theme"]);
      expect(lockedChat()).toEqual(LOCKED);
      expect(asked).toEqual([]);
    });

    test("someone else signing in gets a new page, and nothing of the app until then", async () => {
      await open("dana");
      await leaveThings();
      await become(null);
      await become("omar");
      expect(page!.text()).toBe("");
      expect(asked).toEqual([["reload"]]);
      expect(sent.filter(({ by }) => by === "omar")).toEqual([]);
    });

    test("the same person finds their unsent message", async () => {
      await open("dana");
      await leaveThings();
      await become(null);
      await become("dana");
      expect(page!.text()).toBe("APP, box: Dana's unsent words");
      expect(asked).toEqual([]);
    });

    test("opening the app again finds what was saved", async () => {
      await open("dana");
      await leaveThings();
      await open("dana");
      expect(readThreadMessageCache("danas-chat")).not.toBeNull();
    });
  });
}

test("without this around the app, the next person gets all of it", async () => {
  owner = ({ children }) => children;
  await open("dana");
  await leaveThings();
  await become(null);
  await become("omar");
  expect(page!.text()).toBe("APP, box: Dana's unsent words");
  expect(readThreadMessageCache("danas-chat")).not.toBeNull();
  expect(lockedChat()).not.toEqual(LOCKED);
  expect(sent).toContainEqual({ by: "omar", name: "modelFavorites:save" });
});

test("opening the app as someone else empties the browser first", async () => {
  await open("dana");
  await leaveThings();
  await open("omar");
  expect(saved.local.keys()).toEqual(["theme", LAST_PERSON]);
  expect(saved.local.getItem(LAST_PERSON)).toBe("omar");
});

test("a second tab empties what it saved after the first one did", async () => {
  await open("dana");
  saved.local.clear();
  await leaveThings();
  await become(null);
  expect(saved.local.keys()).toEqual(["theme"]);
});

describe("someone who signed in through another tab", () => {
  /** That tab emptied the browser first. This one saves something after it. */
  const omarSignsInElsewhere = async () => {
    saved.local.clear();
    saved.local.setItem(LAST_PERSON, "omar");
    await leaveThings();
    await become("omar");
  };

  test("gets a new page, and nothing this tab saved in between", async () => {
    await open("dana");
    await omarSignsInElsewhere();
    expect(saved.local.keys()).toEqual(["theme", LAST_PERSON]);
    expect(asked).toEqual([["reload"]]);
  });

  test("gets that too when the last person had been away and come back", async () => {
    await open("dana");
    await become(null);
    await become("dana");
    await omarSignsInElsewhere();
    expect(saved.local.keys()).toEqual(["theme", LAST_PERSON]);
    expect(asked).toEqual([["reload"]]);
  });
});

test("a tab that hears late that someone left keeps the name of whoever came next", async () => {
  await open("dana");
  saved.local.setItem(LAST_PERSON, "omar");
  await leaveThings();
  await become(null);
  expect(saved.local.keys()).toEqual(["theme", LAST_PERSON]);
  expect(saved.local.getItem(LAST_PERSON)).toBe("omar");
});

describe("a visitor", () => {
  test("keeps what they typed when they sign in for the first time", async () => {
    mode = "public";
    await open(null);
    saved.local.setItem("model-favorites", '["auto"]');
    saved.session.setItem("fes:auth-return-to", "/invite/tok");
    await act(async () => setComposerDraft("How do I descale this?"));
    await become("omar");
    expect(page!.text()).toBe("APP, box: How do I descale this?");
    expect(saved.local.getItem("model-favorites")).toBe('["auto"]');
    expect(saved.session.getItem("fes:auth-return-to")).toBe("/invite/tok");
    expect(asked).toEqual([]);
  });

  test("keeps what they typed on a page where someone else's session ended", async () => {
    await open("dana");
    await leaveThings();
    await become(null);
    saved.session.setItem("whirl:composer-prefill", "How do I descale this?");
    await become("omar");
    expect(asked).toEqual([["reload"]]);
    expect(saved.session.getItem("whirl:composer-prefill")).toBe("How do I descale this?");
  });
});

describe("Log out", () => {
  const press = () => act(async () => buttons.signOut("/"));
  const everything = () => ({ local: saved.local.keys(), draft: getComposerDraft(), locked: lockedChat() });

  test("empties the browser once Clerk has said yes, then opens a new page", async () => {
    await open("dana");
    await leaveThings();
    const before = everything();
    let sayYes = () => {};
    signOutReply = () =>
      new Promise((resolve) => {
        sayYes = () => {
          sessions = [];
          resolve();
        };
      });
    await press();
    /* Clerk has taken her off the page and waits for its server. */
    await become(undefined);
    await become(null);
    expect(everything()).toEqual(before);
    expect(asked).toEqual([["signOut"]]);

    await act(async () => sayYes());
    expect(asked).toEqual([["signOut"], ["open", "/"]]);
    expect(page!.text()).toBe("");
    expect(saved.local.keys()).toEqual(["theme", LAST_PERSON]);
    /* The page they left is still there for a moment, and saves something. */
    saved.local.setItem("integrations-installed", "[]");
    await open(null);
    expect(saved.local.keys()).toEqual(["theme"]);
  });

  test("waits for our server to have what was sent right before", async () => {
    await open("dana");
    await leaveThings();
    busy = true;
    await press();
    expect(asked).toEqual([["signOut"]]);
    expect(saved.local.keys()).toEqual(["theme", LAST_PERSON]);

    busy = false;
    await act(async () => [...waiting].forEach((hear) => hear(connection.connectionState())));
    expect(asked).toEqual([["signOut"], ["open", "/"]]);
    expect(waiting.size).toBe(0);
  });

  test("doesn't wait for a server that never answers", async () => {
    await open("dana");
    busy = true;
    jest.useFakeTimers();
    try {
      await press();
      await act(async () => void jest.advanceTimersByTime(4_999));
      expect(asked).toEqual([["signOut"]]);
      await act(async () => void jest.advanceTimersByTime(1));
      expect(asked).toEqual([["signOut"], ["open", "/"]]);
    } finally {
      jest.useRealTimers();
    }
  });

  test("works when the connection has closed already", async () => {
    await open("dana");
    const { connectionState } = connection;
    connection.connectionState = () => {
      throw new Error("ConvexReactClient has already been closed.");
    };
    try {
      await press();
    } finally {
      connection.connectionState = connectionState;
    }
    expect(asked).toEqual([["signOut"], ["open", "/"]]);
  });

  test("loads the page they left again if Back brings it out of the browser's memory", async () => {
    await open("dana");
    await press();
    const back = (persisted: boolean) =>
      act(async () => void dispatchEvent(Object.assign(new Event("pageshow"), { persisted })));
    await back(false);
    expect(asked).toEqual([["signOut"], ["open", "/"]]);
    await back(true);
    expect(asked).toContainEqual(["reload"]);
  });

  test("that Clerk refuses leaves everything, and Stay signed in brings the unsent message along", async () => {
    await open("dana");
    await leaveThings();
    const before = everything();
    signOutReply = async () => {
      here = null;
      throw new Error("Clerk: Internal error");
    };
    await press();
    expect(page!.text()).toStartWith("Couldn't sign you out");
    expect(everything()).toEqual(before);

    await act(async () => buttons.stay());
    expect(asked).toEqual([["signOut"], ["reload"]]);
    expect(takeComposerPrefill()).toBe("Dana's unsent words");
    expect(everything()).toEqual(before);
  });

  test("without a connection says so at once, asks nobody, and they can carry on", async () => {
    await open("dana");
    await leaveThings();
    const before = everything();
    Object.assign(navigator, { onLine: false });
    try {
      await press();
    } finally {
      Reflect.deleteProperty(navigator, "onLine");
    }
    expect(page!.text()).toStartWith("Couldn't sign you out");
    expect(everything()).toEqual(before);
    await act(async () => buttons.stay());
    expect(page!.text()).toBe("APP, box: Dana's unsent words");
    expect(asked).toEqual([]);
  });

  test("works for someone another tab has signed out already", async () => {
    await open("dana");
    await leaveThings();
    sessions = [];
    await press();
    expect(asked).toEqual([["signOut"], ["open", "/"]]);
    expect(saved.local.keys()).toEqual(["theme", LAST_PERSON]);
  });

  test("whose connection goes before Clerk heard doesn't count as done", async () => {
    await open("dana");
    await leaveThings();
    const before = everything();
    signOutReply = async () => {
      here = null;
    };
    await press();
    expect(page!.text()).toStartWith("Couldn't sign you out");
    expect(everything()).toEqual(before);
    expect(asked).toEqual([["signOut"]]);
  });
});
