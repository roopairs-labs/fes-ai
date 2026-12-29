// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, jest, mock, test } from "bun:test";
import { createRequire } from "node:module";
import type { ConvexReactClient } from "convex/react";
import { makeFunctionReference } from "convex/server";
import { act } from "react";

import type { DocumentSync } from "@/lib/document-sync";
import { documents } from "@/lib/unsaved-documents";

import { mountInTest } from "./team/mount-in-test";

/* The app's real connection to Convex, with Clerk and the server's end of the
   socket stood in for. */

const rename = makeFunctionReference<"mutation", { name: string }, null>("workspaces:rename");
const TOKEN_LIFE_S = 60;

let active = false;
/** Whose session this browser has: none is null, and undefined is not known yet. */
let session: string | null | undefined;
/** Clerk's answers stay on their way while this is set. */
let clerkIsDown: boolean;
let tokensMade = 0;

function getToken() {
  if (clerkIsDown) return new Promise(() => {});
  const iat = Math.floor(Date.now() / 1_000);
  const claims = { sub: session, iat, exp: iat + TOKEN_LIFE_S, jti: ++tokensMade };
  return Promise.resolve(`e30.${btoa(JSON.stringify(claims))}.c2ln`);
}

/** The server's end of one socket the app opened. */
class Socket {
  static all: Socket[] = [];
  onopen?: () => void;
  onmessage?: (event: { data: string }) => void;
  onclose?: (event: { code: number }) => void;
  open = true;
  /** Everyone whose token it was shown. */
  readonly people = new Set<string>();
  private asked: number | undefined;
  private version = { querySet: 0, identity: 0, ts: "AAAAAAAAAAA=" };

  constructor() {
    Socket.all.push(this);
    queueMicrotask(() => this.onopen?.());
  }
  send(raw: string) {
    const message = JSON.parse(raw);
    if (message.tokenType === "User") this.people.add(JSON.parse(atob(message.value.split(".")[1])).sub);
    if (message.type === "Mutation") this.asked = message.requestId;
  }
  close() {
    this.open = false;
    queueMicrotask(() => this.onclose?.({ code: 1000 }));
  }
  private say(message: object) {
    return act(async () => this.onmessage?.({ data: JSON.stringify(message) }));
  }
  private move(next: Partial<typeof this.version>) {
    const startVersion = this.version;
    this.version = { ...startVersion, ...next };
    return this.say({ type: "Transition", startVersion, endVersion: this.version, modifications: [] });
  }
  /** Convex asks for a second token as soon as the first one is accepted. */
  async signIn() {
    await this.move({ identity: 1 });
    await this.move({ identity: 2 });
  }
  endToken() {
    return this.say({ type: "AuthError", error: "Token expired", baseVersion: this.version.identity, authUpdateAttempted: false });
  }
  async answer() {
    const ts = "AQAAAAAAAAA=";
    await this.say({ type: "MutationResponse", requestId: this.asked, success: true, result: null, ts, logLines: [] });
    await this.move({ ts });
  }
}

/* Some test files replace these hooks for the rest of the run, in the ES
   module itself. The CommonJS build keeps the real ones. */
const load = createRequire(import.meta.url);
const convexReact: typeof import("convex/react") = load("convex/react");
mock.module("convex/react", () => convexReact);
mock.module("convex/react-clerk", () => load("convex/react-clerk"));
const clerk = { ...(await import("@clerk/nextjs")) };
mock.module("@clerk/nextjs", () => ({
  ...clerk,
  useAuth: () =>
    active ? { isLoaded: session !== undefined, isSignedIn: !!session, sessionId: session, getToken } : clerk.useAuth(),
}));
const { ConvexConnection } = await import("./convex-connection");

let client: ConvexReactClient;
function App() {
  client = convexReact.useConvex();
  return null;
}
const app = () => (
  <ConvexConnection>
    <App />
  </ConvexConnection>
);

let page: Awaited<ReturnType<typeof mountInTest>>;
/** Someone opens the app. */
async function open(first: typeof session) {
  session = first;
  page = await mountInTest(app());
}
/** Clerk now has this session here, or none. */
async function become(next: typeof session) {
  session = next;
  await page.render(app());
}
/** Whether the browser asks before it closes the page. */
function asksBeforeLeaving() {
  const leaving = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(leaving);
  return leaving.defaultPrevented;
}

const { WebSocket } = globalThis;
const address = process.env.NEXT_PUBLIC_CONVEX_URL;
beforeAll(() => {
  active = true;
  globalThis.WebSocket = Socket as unknown as typeof WebSocket;
  process.env.NEXT_PUBLIC_CONVEX_URL = "https://connection-test.convex.cloud";
});
afterAll(() => {
  active = false;
  globalThis.WebSocket = WebSocket;
  process.env.NEXT_PUBLIC_CONVEX_URL = address;
});
beforeEach(() => {
  Socket.all = [];
  clerkIsDown = false;
  jest.useFakeTimers();
});
afterEach(async () => {
  await page.unmount();
  await client.close();
  jest.useRealTimers();
});

describe("the connection to Convex", () => {
  test("stays the same until someone who was signed in is gone", async () => {
    await open(undefined);
    const first = client;
    for (const next of [null, "dana", undefined, "dana"]) {
      await become(next);
      expect(client).toBe(first);
    }
    await become(null);
    const second = client;
    expect(second).not.toBe(first);
    await become("sam");
    expect(client).toBe(second);
  });

  test("is a new one each time someone else takes over in one step", async () => {
    await open("dana");
    await become("sam");
    await become("kim");
    expect(Socket.all.map(({ open, people }) => [open, ...people])).toEqual([
      [false, "dana"],
      [false, "sam"],
      [true, "kim"],
    ]);
  });

  test("works after they sign in again, even when Clerk never answered about the last session", async () => {
    await open("dana");
    await Socket.all[0].signIn();
    clerkIsDown = true;
    await Socket.all[0].endToken();
    expect(Socket.all[0].open).toBe(false);
    await become(null);
    clerkIsDown = false;
    await become("dana again");
    const latest = Socket.all.at(-1)!;
    expect(latest.open).toBe(true);
    expect([...latest.people]).toEqual(["dana again"]);
  });

  test("closes after they sign out, once what they asked has its answer", async () => {
    await open("dana");
    const [first] = Socket.all;
    await first.signIn();
    const saved = client.mutation(rename, { name: "Lopez Restaurants" });
    await become(null);
    expect(first.open).toBe(true);
    await first.answer();
    expect(await saved).toBeNull();
    expect(first.open).toBe(false);
  });

  test("needs no more tokens while it waits to close", async () => {
    await open("dana");
    const [first] = Socket.all;
    await first.signIn();
    void client.mutation(rename, { name: "Lopez Restaurants" });
    await become("sam");
    await act(async () => jest.advanceTimersByTime((TOKEN_LIFE_S - 5) * 1_000));
    expect(first.open).toBe(true);
    expect([...first.people]).toEqual(["dana"]);
  });

  test("asks before the page closes on something unsaved, but only the person it belongs to", async () => {
    await open("dana");
    await Socket.all[0].signIn();
    expect(asksBeforeLeaving()).toBe(false);
    void client.mutation(rename, { name: "Lopez Restaurants" });
    expect(asksBeforeLeaving()).toBe(true);
    await become("sam");
    expect(asksBeforeLeaving()).toBe(false);
  });

  test("asks before the page closes on something typed in a document that isn't saved", async () => {
    await open("dana");
    documents.set("write-up", { isUnsent: true } as DocumentSync);
    expect(asksBeforeLeaving()).toBe(true);
    await become(undefined);
    expect(asksBeforeLeaving()).toBe(false);
    documents.clear();
  });

  test("doesn't ask while Clerk signs them out, because the log-out opens a new page", async () => {
    await open("dana");
    await Socket.all[0].signIn();
    void client.mutation(rename, { name: "Lopez Restaurants" });
    expect(asksBeforeLeaving()).toBe(true);
    await become(undefined);
    expect(asksBeforeLeaving()).toBe(false);
  });
});
