import type { Person } from "./people";
import { OUTSIDE_URL } from "./server";

/** Holds the signed-in person. No cookie means signed out. */
export const PERSON_COOKIE = "e2e_person";

export function personCookie(person: Person): string {
  return encodeURIComponent(JSON.stringify(person));
}

/** What the browser gets in place of Clerk's script. */
export function clerkScript(): string {
  return `(${clerkInPage})(${JSON.stringify(OUTSIDE_URL)}, ${JSON.stringify(PERSON_COOKIE)})`;
}

/** Clerk leaves out the session and the person while it signs someone out. */
type Resources = {
  client: { signedInSessions: object[] };
  session?: object | null;
  user?: object | null;
  organization: null;
};
/** Who is signed in, and in which session. Without one it's their only one. */
type Here = Person & { sessionId?: string };
type Leaving = (() => unknown) | { redirectUrl?: string };

/** Runs in the page. It has the parts of `window.Clerk` that the app and
 *  @clerk/nextjs read. Opening any page with `?as=owner` (or admin, member,
 *  none) signs in as a new person with that seat. */
function clerkInPage(outside: string, cookie: string) {
  /* The app loads this twice, as Clerk's script and as Clerk's UI. */
  if ("Clerk" in window) return;

  const signedOut: Resources = { client: { signedInSessions: [] }, session: null, user: null, organization: null };
  /* The sign-in form lets in whoever a test has made, with any password. */
  let found: Here;
  const form = {
    status: "needs_identifier",
    async password({ identifier }: { identifier: string }) {
      const response = await fetch(`${outside}/people?email=${encodeURIComponent(identifier)}`);
      if (!response.ok) return { error: new Error(`Nobody has the address ${identifier}.`) };
      found = await response.json();
      form.status = "complete";
      return { error: null };
    },
    /* As in Clerk, a ticket is refused while someone is signed in. */
    async ticket({ ticket }: { ticket: string }) {
      if (clerk.client.signedInSessions.length) return { error: new Error("Someone is signed in already.") };
      const response = await fetch(`${outside}/tickets`, { method: "POST", body: JSON.stringify({ ticket }) });
      if (!response.ok) return { error: new Error(await response.text()) };
      found = await response.json();
      form.status = "complete";
      return { error: null };
    },
    async finalize() {
      /* Every sign-in is a session of its own. */
      const sessionId = `sess_${crypto.randomUUID()}`;
      await fetch(`${outside}/sessions`, { method: "POST", body: JSON.stringify({ userId: found.id, sessionId }) });
      found = { ...found, sessionId };
      remember(found);
      show(signedIn(found));
      return { error: null };
    },
  };
  const signIn = { signIn: form, errors: {}, fetchStatus: "idle" };
  const signUp = { signUp: {}, errors: {}, fetchStatus: "idle" };
  const listeners = new Set<(resources: Resources) => void>();

  function signedIn(person: Here): Resources {
    const session = {
      id: person.sessionId ?? `sess_${person.id}`,
      status: "active",
      lastActiveToken: { jwt: { claims: { sub: person.id, aud: "convex" } } },
      getToken: async () => {
        const session = person.sessionId ? `&session=${person.sessionId}` : "";
        return (await fetch(`${outside}/token?user=${person.id}${session}`)).text();
      },
    };
    return { client: { signedInSessions: [session] }, session, user: userOf(person), organization: null };
  }

  function userOf(person: Here) {
    return {
      id: person.id,
      firstName: person.firstName,
      lastName: person.lastName,
      fullName: `${person.firstName} ${person.lastName}`,
      username: null,
      imageUrl: "",
      primaryEmailAddress: { emailAddress: person.email },
      createdAt: new Date(),
      async update(names: { firstName?: string; lastName?: string }) {
        const response = await fetch(`${outside}/names`, { method: "POST", body: JSON.stringify(names) });
        if (!response.ok) throw await response.json();
        remember(Object.assign(person, names));
        show({ ...clerk.__internal_lastEmittedResources, user: userOf(person) });
      },
    };
  }

  function remember(person: Here) {
    document.cookie = `${cookie}=${encodeURIComponent(JSON.stringify(person))}; path=/`;
  }

  function forget() {
    document.cookie = `${cookie}=; path=/; max-age=0`;
  }

  /** Tells the app who is here now. */
  function show(resources: Resources) {
    Object.assign(clerk, resources, { __internal_lastEmittedResources: resources });
    for (const listener of listeners) listener(resources);
  }

  async function whoIsHere(): Promise<Here | null> {
    const url = new URL(location.href);
    const seat = url.searchParams.get("as");
    if (seat === null) {
      const saved = document.cookie.split("; ").find((entry) => entry.startsWith(`${cookie}=`));
      return saved ? JSON.parse(decodeURIComponent(saved.slice(cookie.length + 1))) : null;
    }
    const response = await fetch(`${outside}/people`, { method: "POST", body: JSON.stringify({ seat }) });
    if (!response.ok) throw new Error(`Could not sign in as ${seat}: ${await response.text()}`);
    const person: Person = await response.json();
    remember(person);
    url.searchParams.delete("as");
    history.replaceState(history.state, "", url);
    return person;
  }

  let goTo: (address: string) => unknown;
  const clerk = {
    ...signedOut,
    loaded: false,
    __internal_lastEmittedResources: signedOut,
    async load({ routerPush }: { routerPush?: typeof goTo } = {}) {
      if (routerPush) goTo = routerPush;
      const person = await whoIsHere();
      clerk.loaded = true;
      show(person ? signedIn(person) : signedOut);
    },
    /* Like Clerk's own, it takes the person off the page before its server has
       answered, and leaves it that way if the request fails. Then it calls what
       it was given, or goes to another page through the app's own router. Once
       that is done, it has Next ask for the page again. */
    async signOut(leaving: Leaving = {}) {
      show({ client: clerk.client, session: undefined, user: undefined, organization: null });
      await fetch(`${outside}/sign-out`, { method: "POST" });
      clerk.client = signedOut.client;
      forget();
      await (typeof leaving === "function" ? leaving() : goTo(leaving.redirectUrl ?? "/"));
      show(signedOut);
      (window as unknown as { __internal_onAfterSetActive?: () => void }).__internal_onAfterSetActive?.();
    },
    /** What Clerk does when it hears that a session has ended by itself. */
    async handleUnauthenticated() {
      forget();
      show(signedOut);
    },
    addListener(listener: (resources: Resources) => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    __internal_state: {
      signInSignal: () => signIn,
      signUpSignal: () => signUp,
      __internal_effect: () => () => {},
    },
  };
  Object.assign(window, { __internal_ClerkUICtor: class {}, Clerk: clerk });
}
