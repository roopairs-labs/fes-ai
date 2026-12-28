// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { afterAll, beforeEach, expect, mock, setSystemTime, spyOn, test } from "bun:test";

/* Someone our backend never heard about asks for their address. The route runs
   for real; Clerk and our backend are stood in for. */

const START = Date.parse("2026-12-27T12:00:00Z");
const EMAIL = "dana@acme.test";

/** Who is signed in. Each test has its own person, because the route remembers. */
let person: string | null;
let people = 0;
let claims: { aud?: string };
/** What our backend answers about them. */
let me: { signedIn: boolean; email: string | null };
let metadata: Record<string, unknown>;
/** Everything Clerk was asked for, in order. */
let asked: unknown[][];
let clerkFails: Error | null;

const clerkServer = { ...(await import("@clerk/nextjs/server")) };
mock.module("@clerk/nextjs/server", () => ({
  ...clerkServer,
  auth: async () => ({
    userId: person,
    sessionClaims: person && claims,
    getToken: async (options: { template?: string }) => `${person}'s ${options.template ?? "session"} token`,
  }),
  clerkClient: async () => ({
    users: {
      async getUser(id: string) {
        asked.push(["getUser", id]);
        if (clerkFails) throw clerkFails;
        return { privateMetadata: metadata };
      },
      async updateUserMetadata(id: string, params: { privateMetadata: object }) {
        asked.push(["updateUserMetadata", id, params]);
        metadata = { ...metadata, ...params.privateMetadata };
      },
    },
  }),
}));

const realFetch = globalThis.fetch;
const realConvexUrl = process.env.NEXT_PUBLIC_CONVEX_URL;
const warn = spyOn(console, "warn").mockImplementation(() => {});
process.env.NEXT_PUBLIC_CONVEX_URL = "https://backend.fes.test";
/** The tokens our backend was asked with. */
let tokens: (string | null)[];
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  expect(String(input)).toBe("https://backend.fes.test/api/query");
  expect(String(init?.body)).toContain("membership/access:me");
  tokens.push(new Headers(init?.headers).get("authorization"));
  return Response.json({ status: "success", value: me });
}) as typeof fetch;

const { POST } = await import("./route");

beforeEach(() => {
  setSystemTime(new Date(START));
  person = `user_${++people}`;
  claims = { aud: "convex" };
  me = { signedIn: true, email: null };
  metadata = {};
  asked = [];
  tokens = [];
  clerkFails = null;
  warn.mockClear();
});
afterAll(() => {
  setSystemTime();
  globalThis.fetch = realFetch;
  if (realConvexUrl === undefined) delete process.env.NEXT_PUBLIC_CONVEX_URL;
  else process.env.NEXT_PUBLIC_CONVEX_URL = realConvexUrl;
  warn.mockRestore();
});

const ask = async () => {
  const response = await POST();
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(await response.text()).toBe("");
  return response.status;
};
const written = () => asked.filter(([call]) => call === "updateUserMetadata");

test("it notes the time on the account of whoever is signed in, and changes nothing else", async () => {
  expect(await ask()).toBe(204);
  expect(asked).toEqual([
    ["getUser", person],
    ["updateUserMetadata", person, { privateMetadata: { emailAskedAt: START } }],
  ]);
  expect(tokens).toEqual([`Bearer ${person}'s session token`]);
});

test("someone signed out gets nothing done", async () => {
  person = null;
  expect(await ask()).toBe(401);
  expect(asked).toEqual([]);
  expect(tokens).toEqual([]);
});

test("Clerk isn't asked about someone whose address we have, or whom our backend doesn't know as signed in", async () => {
  me = { signedIn: true, email: EMAIL };
  expect(await ask()).toBe(204);
  person = `user_${++people}`;
  me = { signedIn: false, email: null };
  expect(await ask()).toBe(204);
  expect(tokens).toHaveLength(2);
  expect(asked).toEqual([]);
});

test("asking many times at once reaches Clerk once", async () => {
  await Promise.all(Array.from({ length: 20 }, ask));
  expect(asked.map(([call]) => call)).toEqual(["getUser", "updateUserMetadata"]);
  expect(tokens).toHaveLength(1);
});

test("a minute later they can ask again, and one person never waits for another", async () => {
  await ask();
  setSystemTime(new Date(START + 59_999));
  await ask();
  expect(written()).toHaveLength(1);
  setSystemTime(new Date(START + 60_000));
  await ask();
  expect(written()).toHaveLength(2);

  person = `user_${++people}`;
  metadata = {};
  await ask();
  expect(written()).toHaveLength(3);
});

test("an account another of our servers changed in the last minute is left alone", async () => {
  metadata = { emailAskedAt: START - 59_999 };
  expect(await ask()).toBe(204);
  expect(asked).toEqual([["getUser", person]]);
});

test("without the audience in the session it uses the token made for Convex", async () => {
  claims = {};
  await ask();
  expect(tokens).toEqual([`Bearer ${person}'s convex token`]);
});

test("when Clerk fails it says so, and logs why without the person's details", async () => {
  clerkFails = Object.assign(new Error(`No to ${EMAIL}`), { status: 429, errors: [{ code: "too_many_requests" }] });
  expect(await ask()).toBe(502);
  expect(warn.mock.calls).toEqual([
    ["confirm_email_failed", { name: "Error", status: 429, code: "too_many_requests" }],
  ]);
  /* A Clerk in trouble isn't asked again right away either. */
  expect(await ask()).toBe(204);
  expect(asked).toHaveLength(1);
});
