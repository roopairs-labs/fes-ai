/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { afterEach, beforeEach, expect, vi } from "vitest";

import { api, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import schema from "../schema";
import { hashInviteToken, newInviteToken } from "./invites";

/* Shared by the invite tests: a made-up company, the few steps each test
   starts with, and a stand-in for Resend, so nothing is really sent. */

const ISSUER = "https://test.fes.ai";

export const DAY_MS = 24 * 60 * 60 * 1000;
export type Role = "owner" | "admin" | "member";
export type T = ReturnType<typeof setup>;

export function setup() {
  return convexTest(schema, import.meta.glob("/convex/**/*.ts"));
}

/** Signed in with Clerk's plain session token: no email or name claims. */
export const as = (t: T, subject: string) =>
  t.withIdentity({ subject, issuer: ISSUER, tokenIdentifier: `${ISSUER}|${subject}` });

/** The code a refusal carries, or undefined when nothing was refused. */
export async function code(promise: Promise<unknown>): Promise<string | undefined> {
  return (await refusal(promise))?.code;
}

export async function refusal(
  promise: Promise<unknown>,
): Promise<{ code: string; message: string; inviteId?: string } | undefined> {
  try {
    await promise;
  } catch (error) {
    const data = (error as { data?: { code?: unknown } }).data;
    if (typeof data?.code !== "string") throw error;
    return data as { code: string; message: string; inviteId?: string };
  }
  return undefined;
}

/** What Clerk's webhook stores about a person. */
export async function mirror(t: T, subject: string, email: string, name?: string, verified = true) {
  await t.mutation(internal.membership.emailVerification.recordClerkUser, {
    subject,
    primaryEmail: email,
    primaryEmailVerified: verified,
    name,
    deleted: false,
    eventAt: Date.now(),
  });
}

export async function seedWorkspace(t: T, name: string, people: Array<[string, Role]>) {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const workspaceId = await ctx.db.insert("workspaces", {
      name,
      ownerUserId: people[0]![0],
      createdAt: now,
      kind: "company",
    });
    const seats: Record<string, Id<"memberships">> = {};
    for (const [userId, role] of people) {
      seats[userId] = await ctx.db.insert("memberships", {
        workspaceId,
        userId,
        email: `${userId}@acme.test`,
        role,
        status: "active",
        createdAt: now,
        updatedAt: now,
      });
    }
    return { workspaceId, seats };
  });
}

/** ann owns Acme HVAC, bob is an admin and cat a member. */
export const seedAcme = (t: T) =>
  seedWorkspace(t, "Acme HVAC", [
    ["ann", "owner"],
    ["bob", "admin"],
    ["cat", "member"],
  ]);

export async function invite(t: T, sender: string, email = "dee@acme.test", role: Role = "member") {
  const { inviteId, inviteUrl, expiresAt } = await as(t, sender).mutation(
    api.membership.invites.create,
    { email, role },
  );
  return { inviteId, expiresAt, token: tokenOf(inviteUrl) };
}

export const tokenOf = (url: string) => url.split("/invite/")[1]!;
export const preview = (t: T, token: string) => t.query(api.membership.invites.preview, { token });
export const listed = (t: T, viewer = "ann") => as(t, viewer).query(api.membership.invites.list, {});
export const accept = (t: T, subject: string, args: { token?: string; inviteId?: Id<"invites"> }) =>
  as(t, subject).mutation(api.membership.invites.accept, args);
export const resend = (t: T, sender: string, inviteId: Id<"invites">) =>
  as(t, sender).mutation(api.membership.invites.resend, { inviteId });
export const revoke = (t: T, sender: string, inviteId: Id<"invites">) =>
  as(t, sender).mutation(api.membership.invites.revoke, { inviteId });
export const copyLink = async (t: T, sender: string, inviteId: Id<"invites">) =>
  tokenOf((await as(t, sender).mutation(api.membership.invites.copyLink, { inviteId })).inviteUrl);
export const me = (t: T, subject: string) => as(t, subject).query(api.membership.access.me, {});
/** Joins with the invite they're offered when they open the app. */
export async function takeOffer(t: T, subject: string) {
  const [offer] = (await me(t, subject)).invites;
  return await accept(t, subject, { inviteId: offer!.inviteId });
}
/** The seats at Acme HVAC whose holder uses this address, as ann sees them. */
export const seatsOf = async (t: T, email: string) =>
  (await as(t, "ann").query(api.membership.members.list, {})).filter((seat) => seat.email === email);

/** An invite as it was stored before email: no round, no delivery, and not
 *  checked against the invites or seats already there. */
export async function oldInvite(
  t: T,
  workspaceId: Id<"workspaces">,
  email: string,
  { role = "member" as Role, invitedBy = "ann", expiresIn = 14 * DAY_MS } = {},
) {
  const token = newInviteToken();
  const tokenHash = await hashInviteToken(token);
  const now = Date.now();
  const inviteId = await t.run((ctx) =>
    ctx.db.insert("invites", {
      workspaceId,
      email,
      role,
      tokenHash,
      invitedBy,
      createdAt: now,
      expiresAt: now + expiresIn,
    }),
  );
  return { inviteId, token };
}

/** Approves a request from before they needed a sign-in, which makes an invite. */
export async function approve(t: T, email: string, workspaceId: Id<"workspaces">, role: "admin" | "member" = "member") {
  const requestId = await t.run((ctx) =>
    ctx.db.insert("accessRequests", { email, name: "Dee", status: "pending", createdAt: Date.now() }),
  );
  return await as(t, "user_david").mutation(api.membership.access.decideRequest, {
    requestId,
    decision: "approve",
    placement: { kind: "existing_workspace", workspaceId, role },
  });
}

type Email = {
  from: string;
  to: string[];
  subject: string;
  html: string;
  text: string;
  reply_to?: string;
};

/** What went out, and how the email service answers. */
export const mail = {
  outbox: [] as Email[],
  /** Emails it hasn't answered yet. */
  unanswered: 0,
  answer: (_signal?: AbortSignal | null): Response | Promise<Response> => Response.json({ id: "email_1" }),
};

/** Email set up and switched on, against the stand-in, on a fake clock. */
export function useMail() {
  beforeEach(() => {
    vi.useFakeTimers();
    mail.outbox = [];
    mail.unanswered = 0;
    mail.answer = () => Response.json({ id: "email_1" });
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      if (url !== "https://api.resend.com/emails") throw new Error(`unexpected call to ${url}`);
      mail.outbox.push(JSON.parse(String(init.body)) as Email);
      mail.unanswered += 1;
      try {
        return await mail.answer(init.signal);
      } finally {
        mail.unanswered -= 1;
      }
    });
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.stubEnv("FES_INVITE_EMAIL", "on");
    vi.stubEnv("RESEND_API_KEY", "re_test");
    vi.stubEnv("RESEND_FROM_EMAIL", "FES AI <invites@fes.test>");
    vi.stubEnv("SITE_URL", "https://beta.fes.test");
    vi.stubEnv("FES_ACCESS_MODE", "invite_only");
    vi.stubEnv("FES_PLATFORM_ADMIN_USER_IDS", "user_david");
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });
}

/** Enough for what is due now: convex-test's clock runs a little ahead. */
const MOMENT_MS = 10;

/** Runs what is due after this much time, to its end. */
export async function pass(t: T, ms = MOMENT_MS) {
  vi.advanceTimersByTime(ms);
  await t.finishInProgressScheduledFunctions();
}

/** Starts what is due after this much time. Comes back once each of those jobs
 *  has ended or waits for the email service, however slow the machine is. */
export async function start(t: T, ms = MOMENT_MS) {
  vi.advanceTimersByTime(ms);
  const now = Date.now();
  const working = () =>
    t.run(async (ctx) => {
      const jobs = await ctx.db.system.query("_scheduled_functions").collect();
      // Timers go by whole milliseconds, so one due a fraction from now has fired.
      const started = jobs.filter(({ scheduledTime }) => Math.floor(scheduledTime) <= now);
      return started.filter(({ state }) => state.kind === "pending" || state.kind === "inProgress").length;
    });
  await expect.poll(async () => (await working()) - mail.unanswered, { interval: 5, timeout: 4_000 }).toBe(0);
}

/** Makes the email service wait. It answers when the result is called. */
export function holdAnswer() {
  let release!: (response: Response) => void;
  const held = new Promise<Response>((resolve) => {
    release = resolve;
  });
  mail.answer = () => held;
  return (response = Response.json({ id: "email_late" })) => release(response);
}

/** The one invite link an email carries, as its token. */
export function linkIn(email: Email | undefined): string {
  const links = new Set(`${email?.html}\n${email?.text}`.match(/https:\/\/[^\s"<]+\/invite\/[\w-]+/g));
  expect(links.size).toBe(1);
  return tokenOf([...links][0]!);
}
