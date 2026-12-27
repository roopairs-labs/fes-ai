// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, jest, mock, test } from "bun:test";
import { ClerkAPIResponseError, ClerkOfflineError } from "@clerk/nextjs/errors";
import { act } from "react";

import { mountInTest } from "@/components/team/mount-in-test";

let active = false;
/** Whose session this browser has. */
let session: string | null;
/** How Clerk's next answers go wrong. After those it gives the session's token. */
let failures: Error[];
/** What Clerk was asked for. */
let asked: unknown[];
/** How long an answer is on its way. */
let delivery: Promise<void>;

async function getToken(options?: unknown) {
  asked.push(options);
  const token = session && `token of ${session}`;
  const failure = failures.shift();
  await delivery;
  if (failure) throw failure;
  return token;
}

const clerk = { ...(await import("@clerk/nextjs")) };
mock.module("@clerk/nextjs", () => ({
  ...clerk,
  useAuth: () => (active ? { isLoaded: true, isSignedIn: session !== null, sessionId: session, getToken } : clerk.useAuth()),
}));
const { ASK_AGAIN_MS, useAuthForConvex } = await import("./convex-auth");

type Auth = ReturnType<typeof useAuthForConvex>;
const offline = () => new ClerkOfflineError("Network request failed while offline.");
const answered = (status: number) => new ClerkAPIResponseError("No", { data: [], status });
const pass = (ms: number) => act(async () => jest.advanceTimersByTime(ms));
/** Keeps Clerk's answers on their way until this is called. */
function holdAnswers() {
  let arrive = () => {};
  delivery = new Promise((resolve) => (arrive = resolve));
  return () => arrive();
}

function Convex({ onAuth }: { onAuth: (auth: Auth) => void }) {
  onAuth(useAuthForConvex());
  return null;
}

/** The app on someone's screen, with Convex able to ask it for their token. */
async function openApp() {
  let auth!: Auth;
  const app = () => <Convex onAuth={(next) => (auth = next)} />;
  const page = await mountInTest(app());
  return {
    leave: page.unmount,
    /** Clerk now has this session here, or none. */
    async become(next: string | null) {
      session = next;
      await page.render(app());
    },
    /** What Convex gets for its question, once there is something. */
    ask() {
      const answer: { token?: string | null; error?: unknown } = {};
      auth.getToken({ skipCache: true }).then(
        (token) => (answer.token = token),
        (error) => (answer.error = error),
      );
      return answer;
    },
  };
}

beforeAll(() => {
  active = true;
});
afterAll(() => {
  active = false;
});
beforeEach(() => {
  session = "dana";
  failures = [];
  asked = [];
  delivery = Promise.resolve();
  jest.useFakeTimers();
});
afterEach(() => jest.useRealTimers());

describe("the token Convex asks Clerk for", () => {
  for (const [what, failure] of [
    ["the browser is offline", offline()],
    ["nothing answers", new Error("Clerk: Network error")],
    ["Clerk is down", answered(503)],
    ["Clerk has a problem of its own", answered(500)],
    ["Clerk has had too many requests", answered(429)],
  ] as const) {
    test(`comes later when ${what}`, async () => {
      const app = await openApp();
      failures = [failure, failure];
      const answer = app.ask();
      await pass(0);
      await pass(ASK_AGAIN_MS);
      expect(answer).toEqual({});
      await pass(ASK_AGAIN_MS);
      expect(answer).toEqual({ token: "token of dana" });
      expect(asked).toEqual([{ skipCache: true }, { skipCache: true }, { skipCache: true }]);
      await app.leave();
    });
  }

  test("is refused at once when Clerk says the session is over", async () => {
    const app = await openApp();
    failures = [answered(401)];
    const answer = app.ask();
    await pass(0);
    expect(answer.error).toBeInstanceOf(ClerkAPIResponseError);
    expect(asked).toHaveLength(1);
    await app.leave();
  });

  for (const status of [403, 404, 422]) {
    test(`is refused at once when Clerk answers ${status}`, async () => {
      const app = await openApp();
      failures = [answered(status)];
      const answer = app.ask();
      await pass(0);
      expect(answer.error).toBeInstanceOf(ClerkAPIResponseError);
      expect(asked).toHaveLength(1);
      await app.leave();
    });
  }

  test("stops coming when they sign out while it waits", async () => {
    const app = await openApp();
    failures = [offline()];
    const answer = app.ask();
    await pass(0);
    await app.become(null);
    expect(answer).toEqual({ token: null });
    expect(jest.getTimerCount()).toBe(0);
    expect(asked).toHaveLength(1);
    await app.leave();
  });

  test("leaves no timer behind when Clerk's answer fails after they signed out", async () => {
    const app = await openApp();
    failures = [offline()];
    const arrive = holdAnswers();
    const answer = app.ask();
    await app.become(null);
    arrive();
    await pass(0);
    expect(answer).toEqual({ token: null });
    expect(jest.getTimerCount()).toBe(0);
    await app.leave();
  });

  test("is never the last person's when someone else signs in while it waits", async () => {
    const app = await openApp();
    failures = [offline()];
    const waiting = app.ask();
    await pass(0);
    const arrive = holdAnswers();
    const onItsWay = app.ask();
    await app.become("sam");
    const next = app.ask();
    arrive();
    await pass(ASK_AGAIN_MS);
    expect([waiting, onItsWay, next]).toEqual([{ token: null }, { token: null }, { token: "token of sam" }]);
    await app.leave();
  });

  test("stops coming when the page goes away, and leaves no timer behind", async () => {
    const app = await openApp();
    failures = [offline()];
    const answer = app.ask();
    await pass(0);
    expect(jest.getTimerCount()).toBe(1);
    await app.leave();
    await Promise.resolve();
    expect(answer).toEqual({ token: null });
    expect(jest.getTimerCount()).toBe(0);
  });
});
