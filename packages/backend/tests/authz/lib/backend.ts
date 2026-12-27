import { afterEach, beforeEach } from "bun:test";
import { Glob } from "bun";
import { convexTest } from "convex-test";
import { join } from "node:path";

import schema from "../../../convex/schema";
import { CONVEX_DIR } from "./surface";

/* convex-test under `bun test`. Vite's import.meta.glob is the only missing
   piece, so the module map is built by hand: every .ts and .js file under
   convex/ (the generated ones included), minus tests and declarations. */

const modules: Record<string, () => Promise<unknown>> = {};
for (const rel of new Glob("**/*.{ts,js}").scanSync({ cwd: CONVEX_DIR })) {
  if (rel.endsWith(".test.ts") || rel.endsWith(".d.ts")) continue;
  const path = join(CONVEX_DIR, rel);
  modules[`/convex/${rel}`] = () => import(path);
}

export function newBackend() {
  return convexTest(schema, modules);
}

export type Backend = ReturnType<typeof newBackend>;
export type AccessMode = "invite_only" | "public";

// --- People ------------------------------------------------------------------

export const ISSUER = "https://clerk.authz.test";

export type Identity = { subject: string; issuer: string; tokenIdentifier: string };

/** A plain Clerk session token: a subject and nothing else (no email or name claims). */
export function identity(subject: string): Identity {
  return { subject, issuer: ISSUER, tokenIdentifier: `${ISSUER}|${subject}` };
}

/* Everyone the suite acts as. lib/world.ts seeds what each one holds.
   Acme is the workspace under test; Beta is another company.

   pending        signed in, verified email, a pending access request, no seat
   invited        signed in, verified email, an open invite to Acme not yet accepted, no seat
   removed        signed in, held a member seat in Acme that was removed, no other seat
   member         active member of Acme
   admin          active admin of Acme
   owner          active owner of Acme
   victim         active member of Acme whose private rows the others try to reach
   outsider       active owner of Beta
   platformAdmin  listed in FES_PLATFORM_ADMIN_USER_IDS */
export const PEOPLE = {
  pending: identity("authz_pending"),
  invited: identity("authz_invited"),
  removed: identity("authz_removed"),
  member: identity("authz_member"),
  admin: identity("authz_admin"),
  owner: identity("authz_owner"),
  victim: identity("authz_victim"),
  outsider: identity("authz_outsider"),
  platformAdmin: identity("user_authz_platform"),
} as const;

export type PersonName = keyof typeof PEOPLE;
/** "visitor" is a caller with no session at all. */
export type ActorName = "visitor" | PersonName;

export const emailOf = (person: PersonName) => `${person}@authz.test`;

export function as(t: Backend, actor: ActorName) {
  return actor === "visitor" ? t : t.withIdentity(PEOPLE[actor]);
}

// --- Environment -------------------------------------------------------------

const egress: string[] = [];

/** URLs the code under test tried to fetch since the current test began. */
export function egressAttempts(): readonly string[] {
  return egress;
}

/**
 * Call once at the top of a describe block (or file). Before each test it
 * sets the access mode and the platform admin list and replaces fetch with
 * one that refuses and records, so no test reaches a real provider. After
 * each test it restores every variable it touched: all bun test files share
 * one process.
 */
export function useAuthzEnv(mode: AccessMode, extra: Record<string, string | undefined> = {}) {
  const vars: Record<string, string | undefined> = {
    FES_ACCESS_MODE: mode,
    FES_PLATFORM_ADMIN_USER_IDS: PEOPLE.platformAdmin.subject,
    FES_OWNER_EMAILS: emailOf("platformAdmin"),
    SITE_URL: "https://app.authz.test",
    ...extra,
  };
  let saved: Record<string, string | undefined> = {};
  let realFetch: typeof fetch;
  beforeEach(() => {
    saved = {};
    for (const [key, value] of Object.entries(vars)) {
      saved[key] = process.env[key];
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    egress.length = 0;
    realFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = input instanceof Request ? input.url : String(input);
      egress.push(url);
      throw new Error(`authz harness: outbound request blocked (${url})`);
    }) as typeof fetch;
  });
  afterEach(() => {
    globalThis.fetch = realFetch;
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
}

// --- Outcomes ----------------------------------------------------------------

/** What a call did, in the terms an authorization check cares about. */
export type Outcome =
  /** Refused for who the caller is. `code` is the stable code or the refusal text. */
  | { kind: "denied"; code: string }
  /** Threw for another reason (not found, bad input, a missing key). */
  | { kind: "error"; message: string }
  /** Returned. `empty` is true for null, undefined, [], {} and an empty page. */
  | { kind: "ok"; value: unknown; empty: boolean };

const GATE_CODES = new Set(["NOT_SIGNED_IN", "NOT_A_MEMBER", "FORBIDDEN"]);

/* Handlers written before the coded errors refuse with these texts. */
const REFUSAL_TEXT =
  /^(Not authenticated|Sign in\b|Sign-in\b|Admin access required|Only a workspace owner or admin)/;

export function describeError(error: unknown): { code: string | null; message: string } {
  const data = (error as { data?: unknown } | null)?.data;
  if (data && typeof data === "object" && "code" in data) {
    const message = "message" in data ? String((data as { message: unknown }).message) : "";
    return { code: String((data as { code: unknown }).code), message };
  }
  if (typeof data === "string") return { code: null, message: data };
  return { code: null, message: error instanceof Error ? error.message : String(error) };
}

export function isEmpty(value: unknown): boolean {
  if (value === null || value === undefined) return true;
  if (Array.isArray(value)) return value.length === 0;
  if (typeof value === "object") {
    const record = value as Record<string, unknown>;
    if (Array.isArray(record.page) && "isDone" in record) return record.page.length === 0;
    return Object.keys(record).length === 0;
  }
  return false;
}

export async function attempt(call: () => Promise<unknown>): Promise<Outcome> {
  try {
    const value = await call();
    return { kind: "ok", value, empty: isEmpty(value) };
  } catch (error) {
    const { code, message } = describeError(error);
    if (code !== null && GATE_CODES.has(code)) return { kind: "denied", code };
    if (code === null && REFUSAL_TEXT.test(message)) return { kind: "denied", code: message };
    return { kind: "error", message: code ?? message };
  }
}

/** The stable error code a call was refused with, its text if uncoded, or undefined if it returned. */
export async function codeOf(promise: Promise<unknown>): Promise<string | undefined> {
  try {
    await promise;
  } catch (error) {
    const { code, message } = describeError(error);
    return code ?? `UNCODED: ${message}`;
  }
  return undefined;
}

/** Stops everything a call scheduled, so no deferred turn runs after its test. */
export async function cancelScheduled(t: Backend): Promise<string[]> {
  const names = await t.run(async (ctx) => {
    const jobs = await ctx.db.system.query("_scheduled_functions").collect();
    const pending = jobs.filter((job) => job.state.kind === "pending");
    for (const job of pending) await ctx.scheduler.cancel(job._id);
    return pending.map((job) => job.name);
  });
  await t.finishInProgressScheduledFunctions();
  return names;
}
