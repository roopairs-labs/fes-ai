// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { afterAll, beforeEach, expect, mock, spyOn, test } from "bun:test";

/* A host app's form post, up to the redirect. The two routes run for real; Clerk's
   server API and our backend are stood in for. */

const PASS = "sample-pass.".padEnd(60, "x");
const TICKET = "sample-ticket.".padEnd(60, "y");
const ACME = "https://app.acme-jobs.example";
const DANA = { status: "accepted", userId: "user_dana", app: "Acme Jobs", arrival: "arrival_1" };
const OFFER = { userId: "user_dana", app: "Acme Jobs", arrival: "arrival_1" };

let answer: object;
/** Whether our backend lets a ticket be made. */
let expected: boolean;
let sent: { path: string; args: unknown[] }[];
let minted: unknown[];
let createSignInToken: () => Promise<{ token: string }>;

const clerkServer = { ...(await import("@clerk/nextjs/server")) };
mock.module("@clerk/nextjs/server", () => ({
  ...clerkServer,
  clerkClient: async () => ({
    sessions: {
      getSessionList: async ({ status }: { status: string }) => ({ data: [{ id: `sess_${status}` }], totalCount: 1 }),
    },
    signInTokens: {
      createSignInToken(params: unknown) {
        minted.push(params);
        return createSignInToken();
      },
    },
  }),
}));

const realFetch = globalThis.fetch;
const realConvexUrl = process.env.NEXT_PUBLIC_CONVEX_URL;
const warn = spyOn(console, "warn").mockImplementation(() => {});
process.env.NEXT_PUBLIC_CONVEX_URL = "https://backend.fes.test";
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  expect(String(input)).toBe("https://backend.fes.test/api/mutation");
  const call = JSON.parse(String(init?.body));
  sent.push(call);
  return Response.json({ status: "success", value: call.path === "hostApps/sessions:expectTicket" ? expected : answer });
}) as typeof fetch;

const { POST } = await import("./route");
const ticket = await import("./ticket/route");

beforeEach(() => {
  answer = DANA;
  expected = true;
  sent = [];
  minted = [];
  createSignInToken = async () => ({ token: TICKET });
  warn.mockClear();
});
afterAll(() => {
  globalThis.fetch = realFetch;
  if (realConvexUrl === undefined) delete process.env.NEXT_PUBLIC_CONVEX_URL;
  else process.env.NEXT_PUBLIC_CONVEX_URL = realConvexUrl;
  warn.mockRestore();
});

const FORM = "application/x-www-form-urlencoded";
function post(body = new URLSearchParams({ pass: PASS }).toString(), type = FORM) {
  const headers = { "Content-Type": type, Origin: ACME };
  return POST(new Request("https://fes.test/host-sign-in", { method: "POST", headers, body }));
}
const passSent = () => (sent[0]!.args[0] as { pass: string }).pass;

test("an accepted pass becomes a ticket for that account, in a cookie no script can read", async () => {
  const response = await post();
  expect(sent.map(({ args }) => args[0])).toEqual([
    { pass: PASS, origin: ACME },
    { arrival: "arrival_1", sessionIds: ["sess_active", "sess_pending"] },
  ]);
  expect(minted).toEqual([{ userId: "user_dana", expiresInSeconds: 120 }]);
  expect([response.status, response.headers.get("location")]).toEqual([303, "/host-sign-in/open"]);
  expect(response.headers.get("cache-control")).toBe("no-store");
  const [cookie, ...rules] = response.headers.get("set-cookie")!.split("; ");
  expect(cookie).toStartWith("__Host-fes_host_sign_in=");
  expect(rules).toEqual(["Max-Age=120", "Path=/", "HttpOnly", "SameSite=Strict", "Secure"]);

  const page = () => new Request("https://fes.test/host-sign-in/ticket", { headers: { cookie: `a=b; ${cookie}` } });
  expect(await ticket.GET(page()).json()).toEqual({ ...OFFER, taken: false });
  const taken = ticket.POST(page());
  expect(await taken.json()).toEqual({ ticket: TICKET });

  /* From then on it only says which sign-in this was. */
  const left = taken.headers.get("set-cookie")!.split("; ")[0]!;
  expect(left).not.toContain(TICKET);
  const later = () => new Request("https://fes.test/host-sign-in/ticket", { headers: { cookie: left } });
  expect(await ticket.GET(later()).json()).toEqual({ ...OFFER, taken: true });
  expect(await ticket.POST(later()).json()).toBeNull();
  expect(ticket.DELETE(later()).headers.get("set-cookie")).toStartWith("__Host-fes_host_sign_in=; Max-Age=0;");
});

test("without a ticket there is nothing to see or take", async () => {
  for (const cookie of ["", "__Host-fes_host_sign_in=", "__Host-fes_host_sign_in=%7B", "fes_host_sign_in=%7B%7D"]) {
    const page = new Request("https://fes.test/host-sign-in/ticket", { headers: { cookie } });
    expect(await ticket.GET(page).json()).toBeNull();
    expect(await ticket.POST(page).json()).toBeNull();
  }
});

test("while it's off there is no such page, and Clerk isn't asked", async () => {
  answer = { status: "off" };
  const response = await post();
  expect([response.status, await response.text(), response.headers.get("set-cookie")]).toEqual([404, "", null]);
  expect(minted).toEqual([]);
});

test("a refused pass gets no ticket", async () => {
  for (const [status, address] of [["refused", "?refused=yes"], ["too many", "?refused=wait"]]) {
    answer = { status };
    const response = await post();
    expect(response.headers.get("location")).toBe(`/host-sign-in/open${address}`);
    expect(response.headers.get("set-cookie")).toBeNull();
  }
  expect(minted).toEqual([]);
});

test("no ticket is made unless our backend expects it, and one that took too long isn't used", async () => {
  expected = false;
  expect((await post()).headers.get("location")).toBe("/host-sign-in/open?refused=yes");
  expect(minted).toEqual([]);

  expected = true;
  const clock = spyOn(performance, "now").mockImplementation(() => minted.length * 30_000);
  const late = await post();
  clock.mockRestore();
  expect(minted).toHaveLength(1);
  expect([late.headers.get("location"), late.headers.get("set-cookie")]).toEqual(["/host-sign-in/open?refused=yes", null]);
});

test("anything but a small form with a pass counts as an empty pass", async () => {
  answer = { status: "refused" };
  const form = new URLSearchParams({ pass: PASS }).toString();
  for (const send of [
    () => post(form, "text/plain"),
    () => post(JSON.stringify({ pass: PASS }), "application/json"),
    () => post(""),
    () => post(`${form}&more=${"x".repeat(9_000)}`),
  ]) {
    sent = [];
    await send();
    expect(passSent()).toBe("");
  }
});

test("when Clerk can't make a ticket it says so, and the log has only codes", async () => {
  createSignInToken = async () => {
    throw Object.assign(new Error(`No ticket for user_dana with ${PASS}`), { status: 500, errors: [{ code: "internal_clerk_error" }] });
  };
  const response = await post();
  expect(response.headers.get("location")).toBe("/host-sign-in/open?refused=yes");
  expect(warn.mock.calls).toEqual([["host_sign_in_failed", { name: "Error", status: 500, code: "internal_clerk_error" }]]);
});
