// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { afterAll, beforeEach, expect, mock, spyOn, test } from "bun:test";

/* Pressing Create account on an invite we emailed. The route runs for real;
   Clerk's server API and our backend are stood in for. */

const TOKEN = "sample_invite_".padEnd(43, "x");
const TICKET = "sample-ticket.".padEnd(60, "y");
const EMAIL = "dana@acme.test";
const PASSWORD = "correct horse battery";
const FORM = { password: PASSWORD, firstName: "Dana", lastName: "Ortiz" };

let invite: { status: string; email: string; emailProven?: boolean } | null;
/** Everything Clerk was asked for, in order. */
let asked: [string, unknown][];
let createUser: () => Promise<{ id: string }>;
let createSignInToken: () => Promise<{ token: string }>;

const clerkServer = { ...(await import("@clerk/nextjs/server")) };
mock.module("@clerk/nextjs/server", () => ({
  ...clerkServer,
  clerkClient: async () => ({
    users: {
      createUser(params: unknown) {
        asked.push(["createUser", params]);
        return createUser();
      },
    },
    signInTokens: {
      createSignInToken(params: unknown) {
        asked.push(["createSignInToken", params]);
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
  expect(String(input)).toBe("https://backend.fes.test/api/query");
  expect(String(init?.body)).toContain(TOKEN);
  return Response.json({ status: "success", value: invite });
}) as typeof fetch;

const { POST } = await import("./route");

beforeEach(() => {
  invite = { status: "valid", email: EMAIL, emailProven: true };
  asked = [];
  createUser = async () => ({ id: "user_dana" });
  createSignInToken = async () => ({ token: TICKET });
  warn.mockClear();
});
afterAll(() => {
  globalThis.fetch = realFetch;
  if (realConvexUrl === undefined) delete process.env.NEXT_PUBLIC_CONVEX_URL;
  else process.env.NEXT_PUBLIC_CONVEX_URL = realConvexUrl;
  warn.mockRestore();
});

class ClerkRefusal extends Error {
  static kind = "ClerkAPIResponseError";
  errors: { code: string; message: string; longMessage?: string; meta: { paramName?: string } }[];
  constructor(
    code: string,
    { status = 422, paramName, longMessage }: { status?: number; paramName?: string; longMessage?: string } = {},
  ) {
    super(`Clerk said no to ${EMAIL} with ${PASSWORD}`);
    this.errors = [{ code, message: "is invalid", longMessage, meta: { paramName } }];
    Object.assign(this, { status });
  }
}
const refuse = (...args: ConstructorParameters<typeof ClerkRefusal>) => async () => {
  throw new ClerkRefusal(...args);
};

async function ask(body: BodyInit = JSON.stringify({ token: TOKEN, ...FORM })) {
  const response = await POST(new Request("https://fes.test/invite/account", { method: "POST", body }));
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("no-store");
  return response.json();
}

test("a new person gets an account for the invited address, and a ticket for that account alone", async () => {
  expect(await ask()).toEqual({ userId: "user_dana", ticket: TICKET });
  expect(asked).toEqual([
    ["createUser", { emailAddress: [EMAIL], ...FORM }],
    ["createSignInToken", { userId: "user_dana", expiresInSeconds: 60 }],
  ]);
  expect(warn).not.toHaveBeenCalled();
});

test("the address is the invite's, and only the password and the name are theirs to choose", async () => {
  const extra = { email: "eve@acme.test", emailAddress: ["eve@acme.test"], skipPasswordChecks: true, publicMetadata: { admin: true } };
  await ask(JSON.stringify({ token: TOKEN, ...FORM, ...extra }));
  expect(asked[0]).toEqual(["createUser", { emailAddress: [EMAIL], ...FORM }]);
});

test("only an open invite's emailed link gets one, and Clerk isn't asked for any other", async () => {
  for (const other of [
    null,
    { status: "valid", email: EMAIL, emailProven: false },
    { status: "valid", email: EMAIL },
    ...["expired", "revoked", "replaced", "accepted"].map((status) => ({ status, email: EMAIL, emailProven: true })),
  ]) {
    invite = other;
    expect(await ask()).toBeNull();
  }
  expect(asked).toEqual([]);
});

test("an address with an account never gets a ticket: it would sign them in without their password", async () => {
  createUser = refuse("form_identifier_exists", { paramName: "email_address" });
  expect(await ask()).toEqual({ taken: true });
  expect(asked.map(([call]) => call)).toEqual(["createUser"]);
});

test("a password or a name Clerk refuses is theirs to change", async () => {
  createUser = refuse("form_password_pwned", { paramName: "password", longMessage: "Found in a data breach." });
  expect(await ask()).toEqual({ refused: "Found in a data breach." });
  createUser = refuse("form_param_format_invalid", { paramName: "first_name" });
  expect(await ask()).toEqual({ refused: "is invalid" });
  expect(asked.map(([call]) => call)).toEqual(["createUser", "createUser"]);
  expect(warn).not.toHaveBeenCalled();
});

test("an account without a ticket is still an account", async () => {
  createSignInToken = refuse("internal_clerk_error", { status: 500 });
  expect(await ask()).toEqual({ userId: "user_dana", ticket: null });
});

test("when it can't make one it says so, and logs why without a word of what was sent", async () => {
  const failures: [() => void, BodyInit | undefined, unknown][] = [
    [() => (createUser = refuse("too_many_requests", { status: 429 })), undefined, { status: 429, code: "too_many_requests" }],
    [() => (createUser = refuse("form_data_missing", { paramName: "phone_number" })), undefined, { code: "form_data_missing" }],
    [() => (createUser = async () => Promise.reject(new TypeError(`fetch failed for ${EMAIL}`))), undefined, { name: "TypeError" }],
    [() => {}, `{"token":"${TOKEN}","password":"${PASSWORD}`, { name: "SyntaxError" }],
    [() => {}, "null", { name: "TypeError" }],
  ];
  for (const [breakIt, body, why] of failures) {
    warn.mockClear();
    breakIt();
    expect(await ask(body)).toBeNull();
    expect(warn.mock.calls).toEqual([["invited_account_failed", expect.objectContaining(why)]]);
    const logged = JSON.stringify(warn.mock.calls);
    for (const secret of [TOKEN, EMAIL, PASSWORD]) expect(logged).not.toContain(secret);
  }
});
