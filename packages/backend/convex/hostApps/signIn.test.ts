/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";

import { api, internal } from "../_generated/api";
import schema from "../schema";
import { acmeJobs, goodClaims, ISSUER, makeKeys, signPass } from "./hostApp.fixtures";
import { MAX_REFUSALS_PER_MINUTE } from "./refusals";

/* A host app's sign-in pass, from the signature to whom it signs in. */

const modules = import.meta.glob("/convex/**/*.ts");
const HERE = "https://fes.test";
const THERE = "https://app.acme-jobs.example";
const NOW = Date.UTC(2026, 11, 29, 12);
const SAM = { hostUserId: "acme-7", userId: "user_sam" };

let acme: Awaited<ReturnType<typeof makeKeys>>;
let stranger: typeof acme;
beforeAll(async () => {
  [acme, stranger] = await Promise.all([makeKeys(), makeKeys()]);
});

let logged: unknown[];
beforeEach(() => {
  vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
  vi.stubEnv("SITE_URL", HERE);
  vi.stubEnv("FES_PLATFORM_ADMIN_USER_IDS", "user_pat");
  register(acmeJobs(THERE, acme.publicKey));
  logged = [];
  vi.spyOn(console, "warn").mockImplementation((...line) => void logged.push(line));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const register = (...apps: object[]) => vi.stubEnv("FES_HOST_APPS", JSON.stringify(apps));

type Backend = ReturnType<typeof convexTest>;
type SeatOptions = { kind?: "company" | "platform"; status?: "active" | "removed" };

async function seat(t: Backend, userId: string, { kind = "company", status = "active" }: SeatOptions = {}) {
  await t.run(async (ctx) => {
    const row = { createdAt: NOW, updatedAt: NOW };
    const workspaceId = await ctx.db.insert("workspaces", { name: "Rivera", ownerUserId: userId, createdAt: NOW, kind });
    await ctx.db.insert("memberships", { workspaceId, userId, email: "sam@fes.test", role: "member", status, ...row });
  });
}

/** A backend where Sam has a seat and a link. */
async function open() {
  const t = convexTest(schema, modules);
  await seat(t, SAM.userId);
  await t.mutation(internal.hostApps.links.link, { issuer: ISSUER, ...SAM });
  return t;
}

const claims = (changes: object = {}) => ({ ...goodClaims(HERE, SAM.hostUserId), ...changes });
const redeem = (t: Backend, pass: string, origin = THERE) => t.mutation(api.hostApps.signIn.redeem, { pass, origin });
const send = async (t: Backend, changes?: object) => redeem(t, await signPass(acme.privateKey, claims(changes)));
const rows = (t: Backend, table: "usedHostPasses" | "hostPassRefusals") => t.run((ctx) => ctx.db.query(table).collect());

const SAM_IS_IN = { status: "accepted", userId: SAM.userId, app: "Acme Jobs", arrival: expect.any(String) };
const REFUSED = { status: "refused" };
const SECONDS = Math.floor(NOW / 1000);

test("a good pass signs in the linked person", async () => {
  const t = await open();
  expect(await send(t)).toEqual(SAM_IS_IN);
  expect(logged).toEqual([]);
});

test("a pass made with either of two registered keys works, and with a removed one doesn't", async () => {
  const t = await open();
  register(acmeJobs(THERE, stranger.publicKey, acme.publicKey));
  expect(await send(t)).toEqual(SAM_IS_IN);
  register(acmeJobs(THERE, stranger.publicKey));
  expect(await send(t)).toEqual(REFUSED);
});

describe("one pass, one sign-in", () => {
  test("sent again, it is refused", async () => {
    const t = await open();
    const pass = await signPass(acme.privateKey, claims());
    expect(await redeem(t, pass)).toEqual(SAM_IS_IN);
    expect(await redeem(t, pass)).toEqual(REFUSED);
  });

  test("signed again under the same id, it is refused", async () => {
    const t = await open();
    const jti = "the-same-id-as-before";
    expect(await send(t, { jti })).toEqual(SAM_IS_IN);
    expect(await send(t, { jti, exp: SECONDS + 20 })).toEqual(REFUSED);
  });

  test("a pass for someone who can't come in is used up as well", async () => {
    const t = await open();
    const pass = await signPass(acme.privateKey, claims({ sub: "acme-8" }));
    expect(await redeem(t, pass)).toEqual(REFUSED);
    await t.mutation(internal.hostApps.links.link, { issuer: ISSUER, hostUserId: "acme-8", userId: SAM.userId });
    expect(await redeem(t, pass)).toEqual(REFUSED);
  });

  test("used ones are forgotten only once they have long expired", async () => {
    const t = await open();
    await send(t);
    vi.setSystemTime(NOW + 60 * 60 * 1000);
    expect(await t.mutation(internal.hostApps.signIn.pruneUsed, {})).toBe(0);
    vi.setSystemTime(NOW + 61 * 60 * 1000);
    expect(await t.mutation(internal.hostApps.signIn.pruneUsed, {})).toBe(1);
  });
});

describe("a pass that doesn't hold up is refused before anyone is looked up", () => {
  const good = () => signPass(acme.privateKey, claims());
  const withHeader = (header: object) => signPass(acme.privateKey, claims(), { alg: "ES256", typ: "fes-host-sign-in+jwt", ...header });
  const BAD: [string, () => Promise<string>, string][] = [
    ["signed with another key", () => signPass(stranger.privateKey, claims()), "wrong signature"],
    ["changed after signing", async () => {
      const [header, , signature] = (await good()).split(".");
      const [, other] = (await signPass(stranger.privateKey, claims({ sub: "acme-8" }))).split(".");
      return [header, other, signature].join(".");
    }, "wrong signature"],
    ["without a signature", async () => (await good()).replace(/[^.]+$/, ""), "malformed"],
    ["that says it needs none", () => withHeader({ alg: "none" }), "malformed"],
    ["that brings its own key", async () => signPass(stranger.privateKey, claims(), { alg: "ES256", typ: "fes-host-sign-in+jwt", jwk: stranger.publicKey }), "wrong signature"],
    ["signed for another purpose", () => withHeader({ typ: "JWT" }), "malformed"],
    ["with a header it says we must know", () => withHeader({ crit: ["b64"], b64: false }), "malformed"],
    ["from an unknown issuer", () => signPass(acme.privateKey, claims({ iss: "https://other.example" })), "unknown issuer"],
    ["for another address", () => signPass(acme.privateKey, claims({ aud: "https://other.example" })), "wrong audience"],
    ["for several addresses", () => signPass(acme.privateKey, claims({ aud: [HERE, "https://other.example"] })), "wrong audience"],
    ["that has expired", () => signPass(acme.privateKey, claims({ iat: SECONDS - 30, exp: SECONDS })), "expired"],
    ["from the future", () => signPass(acme.privateKey, claims({ iat: SECONDS + 1, exp: SECONDS + 31 })), "not yet valid"],
    ["not valid before a later time", () => signPass(acme.privateKey, claims({ nbf: SECONDS + 1 })), "not yet valid"],
    ["valid for more than 30 seconds", () => signPass(acme.privateKey, claims({ exp: SECONDS + 31 })), "valid for too long"],
    ["without an end", () => signPass(acme.privateKey, claims({ exp: undefined })), "malformed"],
    ["without an id", () => signPass(acme.privateKey, claims({ jti: undefined })), "malformed"],
    ["for nobody", () => signPass(acme.privateKey, claims({ sub: "" })), "malformed"],
    ["that is far too long", () => signPass(acme.privateKey, claims({ note: "x".repeat(5_000) })), "malformed"],
    ["that is no pass", async () => "hello", "malformed"],
  ];

  test.each(BAD)("%s", async (_, make, why) => {
    const t = await open();
    expect(await redeem(t, await make())).toEqual(REFUSED);
    expect(await rows(t, "usedHostPasses")).toEqual([]);
    expect(logged).toEqual([["[host apps] pass refused", expect.objectContaining({ why })]]);
  });

  test("sent from another site", async () => {
    const t = await open();
    for (const origin of ["https://evil.example", `${THERE}.evil.example`, "null", ""]) {
      expect(await redeem(t, await good(), origin)).toEqual(REFUSED);
    }
    expect(await rows(t, "usedHostPasses")).toEqual([]);
  });
});

describe("a good pass signs in nobody without a link and a seat", () => {
  const link = (t: Backend, userId: string) =>
    t.run((ctx) => ctx.db.insert("hostAppLinks", { issuer: ISSUER, hostUserId: "acme-8", userId, createdAt: NOW }));
  const WHO: [string, string, (t: Backend) => Promise<unknown>][] = [
    ["no link, though the host app sends the email of an account", "no link", async () => {}],
    ["a link to an account that lost its seat", "no active seat", async (t) => {
      await seat(t, "user_dana", { status: "removed" });
      await link(t, "user_dana");
    }],
    ["a link to an account that never had one", "no active seat", (t) => link(t, "user_dana")],
    ["a link to a deleted account", "deleted account", async (t) => {
      await seat(t, "user_dana");
      await link(t, "user_dana");
      await t.run((ctx) =>
        ctx.db.insert("clerkUsers", { subject: "user_dana", primaryEmailVerified: false, deleted: true, eventAt: NOW, updatedAt: NOW }),
      );
    }],
    ["a link to a platform admin", "our own staff", async (t) => {
      await seat(t, "user_pat");
      await link(t, "user_pat");
    }],
    ["a link to someone in the platform's own workspace", "our own staff", async (t) => {
      await seat(t, "user_dana", { kind: "platform" });
      await link(t, "user_dana");
    }],
  ];

  test.each(WHO)("%s: the same answer, and the reason only in the log", async (_, why, prepare) => {
    const t = await open();
    await prepare(t);
    const before = await t.run(async (ctx) => [await ctx.db.query("memberships").collect(), await ctx.db.query("workspaces").collect()]);
    expect(await send(t, { sub: "acme-8", email: "sam@fes.test" })).toEqual(REFUSED);
    expect(logged).toEqual([["[host apps] pass refused", { issuer: ISSUER, why }]]);
    const after = await t.run(async (ctx) => [await ctx.db.query("memberships").collect(), await ctx.db.query("workspaces").collect()]);
    expect(after).toEqual(before);
  });

  test("another host app's link doesn't count", async () => {
    const t = await open();
    const other = { ...acmeJobs(THERE, stranger.publicKey), issuer: "https://other.example" };
    register(acmeJobs(THERE, acme.publicKey), other);
    const pass = await signPass(stranger.privateKey, claims({ iss: other.issuer }));
    expect(await redeem(t, pass)).toEqual(REFUSED);
  });
});

test("too many refusals stop being written down, and a good pass still works", async () => {
  const t = await open();
  const bad = () => redeem(t, "hello");
  for (let n = 0; n < MAX_REFUSALS_PER_MINUTE; n++) expect(await bad()).toEqual(REFUSED);
  expect(await bad()).toEqual({ status: "too many" });
  expect(logged).toHaveLength(MAX_REFUSALS_PER_MINUTE);
  expect(await rows(t, "hostPassRefusals")).toMatchObject([{ count: MAX_REFUSALS_PER_MINUTE }]);
  /* Acme Jobs has a count of its own. */
  expect(await send(t, { sub: "acme-8" })).toEqual(REFUSED);
  expect(await send(t)).toEqual(SAM_IS_IN);
  vi.setSystemTime(NOW + 60_000);
  expect(await bad()).toEqual(REFUSED);
});

test("nothing that is logged says who it was, or has the pass in it", async () => {
  const t = await open();
  const pass = await signPass(acme.privateKey, claims({ sub: "acme-8" }));
  await redeem(t, pass);
  await redeem(t, pass);
  await redeem(t, `${pass}x`);
  const log = JSON.stringify(logged);
  for (const secret of ["acme-8", ...pass.split(".")]) expect(log).not.toContain(secret);
});

describe("switched off", () => {
  test.each([
    ["the variable is unset", undefined],
    ["it is empty", " "],
    ["it isn't a list", "{}"],
    ["it can't be read", "[{"],
    ["its key has a private half", "private"],
    ["its key is of another kind", "another kind"],
    ["its site isn't https", "http"],
  ])("when %s, a good pass is turned away and nothing is written", async (_, value) => {
    const t = await open();
    const app = acmeJobs(THERE, acme.publicKey);
    if (value === "private") register({ ...app, publicKeys: [{ ...acme.publicKey, d: "secret" }] });
    else if (value === "another kind") register({ ...app, publicKeys: [{ kty: "oct", k: "c2VjcmV0" }] });
    else if (value === "http") register({ ...app, origin: "http://app.acme-jobs.example" });
    else vi.stubEnv("FES_HOST_APPS", value);
    expect(await send(t)).toEqual({ status: "off" });
    expect(await rows(t, "usedHostPasses")).toEqual([]);
    expect(await rows(t, "hostPassRefusals")).toEqual([]);
  });
});

describe("linking, by hand", () => {
  const link = (t: Backend, changes: object = {}) =>
    t.mutation(internal.hostApps.links.link, { issuer: ISSUER, ...SAM, ...changes });

  test("the same link twice is fine, and to another account is refused", async () => {
    const t = await open();
    await link(t);
    await seat(t, "user_dana");
    await expect(link(t, { userId: "user_dana" })).rejects.toThrow("ALREADY_LINKED");
    expect(await send(t)).toEqual(SAM_IS_IN);
  });

  test("only for a registered app and an account with a seat that isn't our staff's", async () => {
    const t = await open();
    await expect(link(t, { issuer: "https://other.example" })).rejects.toThrow("UNKNOWN_HOST_APP");
    for (const userId of ["user_nobody", "user_pat"]) {
      await expect(link(t, { hostUserId: "acme-9", userId })).rejects.toThrow("ACCOUNT_NOT_LINKABLE");
    }
  });

  test("once it's gone, so is the way in", async () => {
    const t = await open();
    const person = { issuer: ISSUER, hostUserId: SAM.hostUserId };
    expect(await t.mutation(internal.hostApps.links.unlink, person)).toBe(true);
    expect(await t.mutation(internal.hostApps.links.unlink, person)).toBe(false);
    expect(await send(t)).toEqual(REFUSED);
  });
});
