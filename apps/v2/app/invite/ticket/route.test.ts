// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { afterAll, beforeEach, expect, mock, spyOn, test } from "bun:test";

/* Pressing Create account on an invite we emailed. The route runs for real;
   Clerk's server API, its ticket link and our backend are stood in for. */

const TOKEN = "sample_invite_".padEnd(43, "x");
const TICKET = "sample-ticket.".padEnd(60, "y");
const EMAIL = "dana@acme.test";
const LINK = "https://clerk.fes.test/v1/tickets/accept?ticket=" + TICKET;

let invite: { status: string; email: string; emailProven?: boolean } | null;
let accounts: number;
let created: Record<string, unknown>[];
let createInvitation: () => Promise<{ url?: string }>;
let openLink: () => Response;

mock.module("@clerk/nextjs/server", () => ({
  clerkClient: async () => ({
    users: { getCount: async () => accounts },
    invitations: {
      createInvitation: (params: Record<string, unknown>) => {
        created.push(params);
        return createInvitation();
      },
    },
  }),
}));

const sentOnTo = (query: string) => () =>
  new Response(null, { status: 303, headers: { location: `https://fes.test/?${query}` } });

const realFetch = globalThis.fetch;
const realConvexUrl = process.env.NEXT_PUBLIC_CONVEX_URL;
const warn = spyOn(console, "warn").mockImplementation(() => {});
process.env.NEXT_PUBLIC_CONVEX_URL = "https://backend.fes.test";
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  if (String(input) === LINK) {
    expect(init?.redirect).toBe("manual");
    return openLink();
  }
  expect(String(input)).toBe("https://backend.fes.test/api/query");
  expect(String(init?.body)).toContain(TOKEN);
  return Response.json({ status: "success", value: invite });
}) as typeof fetch;

const { POST } = await import("./route");

beforeEach(() => {
  invite = { status: "valid", email: EMAIL, emailProven: true };
  accounts = 0;
  created = [];
  createInvitation = async () => ({ url: LINK });
  openLink = sentOnTo(`__clerk_ticket=${TICKET}&__clerk_status=sign_up`);
  warn.mockClear();
});
afterAll(() => {
  globalThis.fetch = realFetch;
  if (realConvexUrl === undefined) delete process.env.NEXT_PUBLIC_CONVEX_URL;
  else process.env.NEXT_PUBLIC_CONVEX_URL = realConvexUrl;
  warn.mockRestore();
});

async function ask(body: unknown = { token: TOKEN }) {
  const response = await POST(
    new Request("https://fes.test/invite/ticket", { method: "POST", body: JSON.stringify(body) }),
  );
  return { status: response.status, stored: response.headers.get("cache-control"), ...(await response.json()) };
}

test("a new person gets a ticket for the invited address, and Clerk emails nobody", async () => {
  expect(await ask()).toEqual({ status: 200, stored: "no-store", ticket: TICKET });
  expect(created).toEqual([expect.objectContaining({ emailAddress: EMAIL, notify: false })]);
  expect(warn).not.toHaveBeenCalled();
});

test("someone with an account never gets one: it would sign them in without their password", async () => {
  accounts = 1;
  expect((await ask()).ticket).toBeNull();
  expect(created).toEqual([]);

  accounts = 0;
  openLink = sentOnTo(`__clerk_ticket=${TICKET}&__clerk_status=sign_in`);
  expect((await ask()).ticket).toBeNull();
});

test("only an open invite's emailed link gets one", async () => {
  for (const other of [
    null,
    { status: "valid", email: EMAIL, emailProven: false },
    { status: "valid", email: EMAIL },
    { status: "expired", email: "da***@acme.test", emailProven: true },
  ]) {
    invite = other;
    expect((await ask()).ticket).toBeNull();
  }
  expect((await ask({})).ticket).toBeNull();
  expect((await ask(null)).ticket).toBeNull();
  expect(created).toEqual([]);
  expect(warn).not.toHaveBeenCalled();
});

test("when Clerk won't make one the answer is still an answer, and the log says why", async () => {
  const refused = Object.assign(new Error("Too Many Requests"), { status: 429 });
  const failures: [() => void, string][] = [
    [() => (createInvitation = async () => Promise.reject(refused)), "Too Many Requests"],
    [() => (createInvitation = async () => ({})), "no link"],
    [() => (openLink = () => new Response("<html>One moment</html>")), "no ticket"],
  ];
  for (const [breakIt, reason] of failures) {
    warn.mockClear();
    createInvitation = async () => ({ url: LINK });
    breakIt();
    expect(await ask()).toEqual({ status: 200, stored: "no-store", ticket: null });
    const logged = JSON.stringify(warn.mock.calls);
    expect(logged).toContain(reason);
    for (const secret of [TOKEN, TICKET, EMAIL]) expect(logged).not.toContain(secret);
  }
});
