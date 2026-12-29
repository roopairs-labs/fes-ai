import {
  actionGeneric as baseActionGeneric,
  makeFunctionReference,
  mutationGeneric as baseMutationGeneric,
  queryGeneric as baseQueryGeneric,
  type RegisteredAction,
  type UserIdentity,
} from "convex/server";
import { ConvexError, type ObjectType, type PropertyValidators } from "convex/values";

import type { Doc, Id } from "../_generated/dataModel";
import {
  action as baseAction,
  httpAction as baseHttpAction,
  internalMutation,
  internalQuery,
  mutation as baseMutation,
  query as baseQuery,
  type ActionCtx,
  type MutationCtx,
  type QueryCtx,
} from "../_generated/server";
import { recordWorkspaceEvent } from "../workspaceEvents/record";
import { roleAtLeast, type Role } from "./permissions";
import { isOpen, withdrawAnswers } from "./requestInvites";

export { roleAtLeast, type Role };

/* Team beta access control.

   FES_ACCESS_MODE decides who may use the product. It fails closed:
   - exactly "public": anyone signed in (the open product).
   - anything else, including unset, blank, a typo or "Public": invite_only,
     where only active workspace members and platform admins get in.
   The release sets the variable together with the deploy; a backend that
   should stay open must set "public" explicitly.

   Platform admins are the Clerk user ids (user_...) listed in
   FES_PLATFORM_ADMIN_USER_IDS. That list is the only source of truth.
   FES_OWNER_EMAILS is a hint used to keep those people's addresses out of
   company invites; it never grants anything by itself. Platform admins
   decide access requests and hold an owner seat in the platform workspace
   (kind "platform", shown as "Roopairs"; never found by name). Removing a
   subject from the list ends their platform-admin powers on the next call;
   the owner seat they already hold stays an ordinary owner seat in the
   platform workspace until another owner removes it.

   Seats are pinned to the Clerk subject. The same email under a different
   subject is a different person and needs a new invite or request. Each
   user holds at most one active seat; activateSeat is the only writer.
   Seats are created lazily on their first mutation (or by
   membership/members:bootstrapOwner).

   The guarded builders at the bottom (query, mutation, action and the
   *Generic variants) wrap every public function outside this folder, so
   enforcement never depends on each handler remembering to call a helper. */

export type AccessMode = "public" | "invite_only";
export type MembershipErrorCode = "NOT_SIGNED_IN" | "NOT_A_MEMBER" | "FORBIDDEN";

export type MemberContext = {
  userId: string;
  workspaceId: Id<"workspaces">;
  role: Role;
  email: string;
};

export type AccessContext = {
  userId: string;
  workspaceId: Id<"workspaces"> | null;
  role: Role | null;
};

type DbCtx = QueryCtx | MutationCtx;
type AnyCtx = QueryCtx | MutationCtx | ActionCtx;

export const PLATFORM_WORKSPACE_NAME = "Roopairs";

export function accessMode(): AccessMode {
  return process.env.FES_ACCESS_MODE === "public" ? "public" : "invite_only";
}

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

export function ownerEmails(): Set<string> {
  return new Set(
    (process.env.FES_OWNER_EMAILS ?? "")
      .split(",")
      .map(normalizeEmail)
      .filter((email) => email !== ""),
  );
}

export function platformAdminUserIds(): Set<string> {
  return new Set(
    (process.env.FES_PLATFORM_ADMIN_USER_IDS ?? "")
      .split(",")
      .map((id) => id.trim())
      .filter((id) => id !== ""),
  );
}

export function isPlatformAdminUserId(userId: string): boolean {
  return platformAdminUserIds().has(userId);
}

export function isPlatformAdmin(identity: UserIdentity): boolean {
  return isPlatformAdminUserId(identity.subject);
}

/** Addresses that must never be invited into a company workspace. */
export function isReservedEmail(email: string): boolean {
  return ownerEmails().has(normalizeEmail(email));
}

export function membershipError(code: MembershipErrorCode): ConvexError<{
  code: MembershipErrorCode;
  message: string;
}> {
  const message =
    code === "NOT_SIGNED_IN"
      ? "Sign in to continue."
      : code === "NOT_A_MEMBER"
        ? "Your account does not have access yet."
        : "You do not have permission to do that.";
  return new ConvexError({ code, message });
}

/** Coded error for the membership API. `code` is stable; `message` is user-facing. */
export function appError(code: string, message: string) {
  return new ConvexError({ code, message });
}

function isActionCtx(ctx: AnyCtx): ctx is ActionCtx {
  return !("db" in ctx);
}

function isMutationCtx(ctx: DbCtx): ctx is MutationCtx {
  return "scheduler" in ctx;
}

/**
 * The person signed in here, or null. Clerk marks a session `sts: "pending"`
 * while a sign-in step is still owed, and adds `act` when someone else opened
 * it. The gate reads the caller through this, and so must a function outside it.
 */
export async function signedInIdentity(ctx: AnyCtx): Promise<UserIdentity | null> {
  const identity = await ctx.auth.getUserIdentity();
  if (!identity || identity.sts === "pending" || identity.act != null) return null;
  return identity;
}

async function requireIdentity(ctx: AnyCtx): Promise<UserIdentity> {
  const identity = await signedInIdentity(ctx);
  if (!identity) throw membershipError("NOT_SIGNED_IN");
  return identity;
}

// --- Resolution ------------------------------------------------------------

/** What the caller holds, without writing anything. */
export type Resolution = {
  userId: string;
  email: string | null;
  platformAdmin: boolean;
  membershipId: Id<"memberships"> | null;
  workspaceId: Id<"workspaces"> | null;
  role: Role | null;
  /** Platform admin with no membership yet; the next mutation creates it. */
  needsBootstrap: boolean;
};

export async function activeMembershipFor(
  ctx: DbCtx,
  userId: string,
): Promise<Doc<"memberships"> | null> {
  // Deterministic: the oldest active seat. activateSeat keeps it to one.
  return await ctx.db
    .query("memberships")
    .withIndex("by_user_status", (q) => q.eq("userId", userId).eq("status", "active"))
    .first();
}

/**
 * A seat keeps the address it was created with. Once its holder uses another
 * one, that address is free for someone else. A blank one is nobody's.
 */
export async function seatStillUses(
  ctx: DbCtx,
  seat: Doc<"memberships">,
  email: string,
): Promise<boolean> {
  if (!email) return false;
  const current = await mirroredPrimaryEmail(ctx, seat.userId);
  return current === null || current === email;
}

/**
 * A seat is what they were asking for, so nothing of theirs is left waiting,
 * and an invite our staff sent for another workspace no longer works.
 * Requests from before asking needed an account are found by their address.
 * What closes takes the seat's address, as when our staff decide one: with an
 * older one, a refusal at the seat's address would be their latest answer.
 */
async function closeOpenRequests(
  ctx: MutationCtx,
  { userId, email }: { userId: string; email: string },
  now: number,
): Promise<void> {
  const theirs = await ctx.db
    .query("accessRequests")
    .withIndex("by_user", (q) => q.eq("userId", userId))
    .order("desc")
    .take(20);
  const withoutAccount = await ctx.db
    .query("accessRequests")
    .withIndex("by_user_email", (q) => q.eq("userId", undefined).eq("email", email))
    .order("desc")
    .take(20);
  for (const request of [...theirs, ...withoutAccount]) {
    if (!isOpen(request)) continue;
    await withdrawAnswers(ctx, request._id);
    await ctx.db.patch(request._id, {
      status: "approved",
      decidedAt: request.decidedAt ?? now,
      email: email || request.email,
    });
  }
}

/**
 * The single writer for active seats. Runs inside the caller's mutation, so
 * the check and the write commit together (Convex mutations are
 * serializable). Reuses only a seat with the same subject in the same
 * workspace; a same-email seat under another subject is never rebound.
 */
export async function activateSeat(
  ctx: MutationCtx,
  seat: {
    workspaceId: Id<"workspaces">;
    userId: string;
    email: string;
    name?: string;
    role: Role;
  },
): Promise<Doc<"memberships">> {
  const now = Date.now();
  const email = normalizeEmail(seat.email);
  const current = await activeMembershipFor(ctx, seat.userId);
  if (current) {
    if (current.workspaceId !== seat.workspaceId) {
      throw appError(
        "ALREADY_IN_WORKSPACE",
        "You already belong to another Service Company workspace. Leave it before joining this one.",
      );
    }
    return current;
  }
  const sameEmail = await ctx.db
    .query("memberships")
    .withIndex("by_workspace_email", (q) =>
      q.eq("workspaceId", seat.workspaceId).eq("email", email),
    )
    .take(100);
  for (const row of sameEmail) {
    if (row.status !== "active" || row.userId === seat.userId) continue;
    if (await seatStillUses(ctx, row, email)) {
      throw appError(
        "EMAIL_SEAT_TAKEN",
        "Another account with this email already has a seat in this workspace.",
      );
    }
  }
  await closeOpenRequests(ctx, { userId: seat.userId, email }, now);
  let membershipId = sameEmail.find((row) => row.userId === seat.userId)?._id;
  if (membershipId) {
    await ctx.db.patch(membershipId, { role: seat.role, status: "active", updatedAt: now });
  } else {
    membershipId = await ctx.db.insert("memberships", {
      workspaceId: seat.workspaceId,
      userId: seat.userId,
      email,
      ...(seat.name ? { name: seat.name } : {}),
      role: seat.role,
      status: "active",
      createdAt: now,
      updatedAt: now,
    });
  }
  await recordWorkspaceEvent(ctx, seat, {
    kind: "member_joined", userId: seat.userId, role: seat.role,
  });
  return (await ctx.db.get(membershipId))!;
}

export async function platformWorkspace(
  ctx: DbCtx,
): Promise<Doc<"workspaces"> | null> {
  return await ctx.db
    .query("workspaces")
    .withIndex("by_kind", (q) => q.eq("kind", "platform"))
    .first();
}

/**
 * The verified primary email the Clerk webhook mirrored for this subject,
 * or null. Clerk's plain Convex session token carries no email claim, so
 * this row, not the token, is the source of a person's address.
 */
export async function mirroredPrimaryEmail(
  ctx: DbCtx,
  subject: string,
): Promise<string | null> {
  const row = await ctx.db
    .query("clerkUsers")
    .withIndex("by_subject", (q) => q.eq("subject", subject))
    .first();
  if (!row || row.deleted || !row.primaryEmailVerified || !row.primaryEmail) return null;
  return normalizeEmail(row.primaryEmail);
}

/** The name the Clerk webhook mirrored for this subject (first plus last), or undefined. */
export async function mirroredName(ctx: DbCtx, subject: string): Promise<string | undefined> {
  const row = await ctx.db
    .query("clerkUsers")
    .withIndex("by_subject", (q) => q.eq("subject", subject))
    .first();
  if (!row || row.deleted) return undefined;
  return row.name?.trim() || undefined;
}

/** Whether Clerk has told us this account was deleted. */
export async function isAccountDeleted(
  ctx: { db: QueryCtx["db"] },
  subject: string,
): Promise<boolean> {
  const row = await ctx.db
    .query("clerkUsers")
    .withIndex("by_subject", (q) => q.eq("subject", subject))
    .first();
  return row?.deleted === true;
}

/** Whether this is one of our own admins, with an account that still exists. */
async function isActivePlatformAdmin(ctx: DbCtx, userId: string): Promise<boolean> {
  return isPlatformAdminUserId(userId) && !(await isAccountDeleted(ctx, userId));
}

/**
 * Best known email and name for labels and notifications (not for
 * enrollment, which uses confirmedEmailFor). Clerk's plain Convex session
 * token has no email or name claims, so this reads the webhook-mirrored
 * clerkUsers row, then the caller's active seat. Token claims are never
 * read: a JWT template's email is unverified and its name is self-set.
 */
export async function profileFor(
  ctx: DbCtx,
  identity: UserIdentity,
): Promise<{ email: string | null; name: string | undefined }> {
  const row = await ctx.db
    .query("clerkUsers")
    .withIndex("by_subject", (q) => q.eq("subject", identity.subject))
    .first();
  const live = row && !row.deleted ? row : null;
  const seat = await activeMembershipFor(ctx, identity.subject);
  return {
    email:
      (live?.primaryEmailVerified && live.primaryEmail ? normalizeEmail(live.primaryEmail) : null) ??
      seat?.email ??
      null,
    name: live?.name ?? seat?.name ?? undefined,
  };
}

/**
 * The address to show for a seated user: the mirror's current verified
 * primary email, else the seat's own (possibly stale) address, else null.
 * Display only. Never use it to decide access or to match an invite.
 */
export async function displayEmailFor(
  ctx: DbCtx,
  userId: string,
  seatEmail: string | undefined,
): Promise<string | null> {
  return (await mirroredPrimaryEmail(ctx, userId)) ?? (seatEmail || null);
}

export async function resolveIdentity(
  ctx: DbCtx,
  identity: UserIdentity,
): Promise<Resolution> {
  const userId = identity.subject;
  // The email here is a display label only: access keys on the subject and
  // the seat row, never on an address. The label prefers the Clerk webhook
  // mirror's current verified primary email (a person who changed their
  // address in Clerk shows the new one), then the address the seat was
  // created with. A token email, even one marked verified, never outranks
  // them (convex-standard R9); the token is only ever compared against the
  // mirror (confirmedEmailFor).
  const platformAdmin = await isActivePlatformAdmin(ctx, userId);
  const membership = await activeMembershipFor(ctx, userId);
  if (membership) {
    return {
      userId,
      email: await displayEmailFor(ctx, userId, membership.email),
      platformAdmin,
      membershipId: membership._id,
      workspaceId: membership.workspaceId,
      role: membership.role,
      needsBootstrap: false,
    };
  }
  if (platformAdmin) {
    const workspace = await platformWorkspace(ctx);
    return {
      userId,
      email: await mirroredPrimaryEmail(ctx, userId),
      platformAdmin,
      membershipId: null,
      workspaceId: workspace?._id ?? null,
      role: "owner",
      needsBootstrap: true,
    };
  }
  return {
    userId,
    email: await mirroredPrimaryEmail(ctx, userId),
    platformAdmin,
    membershipId: null,
    workspaceId: null,
    role: null,
    needsBootstrap: false,
  };
}

/**
 * Gives a platform admin their owner seat in the Roopairs workspace,
 * creating the workspace if needed. Idempotent. If the user already holds an
 * active membership anywhere, that one is returned (one seat per user).
 */
export async function ensureOwnerSeat(
  ctx: MutationCtx,
  user: { userId: string; email: string; name?: string },
): Promise<Doc<"memberships">> {
  if (!isPlatformAdminUserId(user.userId)) throw membershipError("FORBIDDEN");
  const existing = await activeMembershipFor(ctx, user.userId);
  if (existing) return existing;
  // A session token outlives its account by up to a minute.
  if (await isAccountDeleted(ctx, user.userId)) throw membershipError("FORBIDDEN");
  let workspace = await platformWorkspace(ctx);
  if (!workspace) {
    const workspaceId = await ctx.db.insert("workspaces", {
      name: PLATFORM_WORKSPACE_NAME,
      ownerUserId: user.userId,
      createdAt: Date.now(),
      kind: "platform",
    });
    workspace = (await ctx.db.get(workspaceId))!;
  }
  return await activateSeat(ctx, {
    workspaceId: workspace._id,
    userId: user.userId,
    email: user.email,
    name: user.name,
    role: "owner",
  });
}

async function bootstrapFromIdentity(
  ctx: MutationCtx,
  identity: UserIdentity,
): Promise<Doc<"memberships">> {
  // Admin is decided by subject only; the email is just the seat's label.
  if (!isPlatformAdmin(identity)) throw membershipError("NOT_A_MEMBER");
  const profile = await profileFor(ctx, identity);
  return await ensureOwnerSeat(ctx, {
    userId: identity.subject,
    email: profile.email ?? "",
    name: profile.name,
  });
}

/** Internal: the action path reads membership through this query. */
export const resolveForAction = internalQuery({
  args: {},
  handler: async (ctx): Promise<Resolution | null> => {
    const identity = await signedInIdentity(ctx);
    if (!identity) return null;
    return await resolveIdentity(ctx, identity);
  },
});

/** Internal: actions create a platform admin's seat through this mutation. */
export const bootstrapSelfForAction = internalMutation({
  args: {},
  handler: async (ctx): Promise<Resolution | null> => {
    const identity = await signedInIdentity(ctx);
    if (!identity) return null;
    if (isPlatformAdmin(identity)) await bootstrapFromIdentity(ctx, identity);
    return await resolveIdentity(ctx, identity);
  },
});

const resolveForActionRef = makeFunctionReference<
  "query",
  Record<string, never>,
  Resolution | null
>("membership/guard:resolveForAction");
const bootstrapSelfForActionRef = makeFunctionReference<
  "mutation",
  Record<string, never>,
  Resolution | null
>("membership/guard:bootstrapSelfForAction");

/**
 * Current caller's resolution. Mutations and actions create a platform
 * admin's owner seat on first use; queries only report it.
 */
async function resolveCaller(
  ctx: AnyCtx,
  identity: UserIdentity,
): Promise<Resolution> {
  if (isActionCtx(ctx)) {
    let resolved = await ctx.runQuery(resolveForActionRef, {});
    if (resolved?.needsBootstrap) {
      resolved = await ctx.runMutation(bootstrapSelfForActionRef, {});
    }
    if (!resolved) throw membershipError("NOT_SIGNED_IN");
    return resolved;
  }
  const resolved = await resolveIdentity(ctx, identity);
  if (resolved.needsBootstrap && isMutationCtx(ctx)) {
    await bootstrapFromIdentity(ctx, identity);
    return await resolveIdentity(ctx, identity);
  }
  return resolved;
}

// --- Public helpers ----------------------------------------------------------

/**
 * Requires an active workspace member (or a platform admin, who is an owner
 * of Roopairs). Works for query, mutation and action ctx.
 */
export async function requireMember(
  ctx: AnyCtx,
  opts?: { minRole?: Role },
): Promise<MemberContext> {
  const identity = await requireIdentity(ctx);
  const resolved = await resolveCaller(ctx, identity);
  if (!resolved.role) throw membershipError("NOT_A_MEMBER");
  if (!resolved.workspaceId) {
    // Platform admin before their seat exists, seen from a query.
    throw membershipError("NOT_A_MEMBER");
  }
  if (opts?.minRole && !roleAtLeast(resolved.role, opts.minRole)) {
    throw membershipError("FORBIDDEN");
  }
  return {
    userId: resolved.userId,
    workspaceId: resolved.workspaceId,
    role: resolved.role,
    email: resolved.email ?? "",
  };
}

/** What a deferred turn says when it stops because access ended. */
export const ACCESS_ENDED_NOTICE =
  "Your FES AI access has ended, so I stopped here. Ask your workspace admin if this looks wrong.";

/**
 * For deferred work (a scheduled chat turn, an approved agent action) that
 * runs after the request that started it: true when the mode is public, the
 * user is a platform admin, or they hold an active seat right now. Takes the
 * user id captured by the authenticated mutation, since scheduled functions
 * have no ctx.auth of their own.
 */
export async function isStillAllowed(ctx: DbCtx, userId: string): Promise<boolean> {
  if (accessMode() === "public") return true;
  if (await isActivePlatformAdmin(ctx, userId)) return true;
  return (await activeMembershipFor(ctx, userId)) !== null;
}

/** Throws NOT_A_MEMBER when isStillAllowed is false. */
export async function assertStillAllowed(ctx: DbCtx, userId: string): Promise<void> {
  if (!(await isStillAllowed(ctx, userId))) throw membershipError("NOT_A_MEMBER");
}

/** Requires a Clerk subject in FES_PLATFORM_ADMIN_USER_IDS whose account still exists. */
export async function requirePlatformAdmin(
  ctx: DbCtx,
): Promise<{ userId: string; email: string }> {
  const { subject } = await requireIdentity(ctx);
  if (!(await isActivePlatformAdmin(ctx, subject))) throw membershipError("FORBIDDEN");
  return { userId: subject, email: (await mirroredPrimaryEmail(ctx, subject)) ?? "" };
}

/**
 * invite_only: same as requireMember. explicit public: only requires
 * sign-in and reports the membership when there is one.
 */
export async function requireAccess(ctx: AnyCtx): Promise<AccessContext> {
  if (accessMode() === "invite_only") {
    const member = await requireMember(ctx);
    return {
      userId: member.userId,
      workspaceId: member.workspaceId,
      role: member.role,
    };
  }
  const identity = await requireIdentity(ctx);
  const resolved = isActionCtx(ctx)
    ? await ctx.runQuery(resolveForActionRef, {})
    : await resolveIdentity(ctx, identity);
  return {
    userId: identity.subject,
    workspaceId: resolved?.workspaceId ?? null,
    role: resolved?.role ?? null,
  };
}

/** Shared sign-in check for handlers: enforces access, returns the user id. */
export async function requireUserId(ctx: AnyCtx): Promise<string> {
  if (accessMode() === "invite_only") return (await requireMember(ctx)).userId;
  return (await requireIdentity(ctx)).subject;
}

/**
 * The gate every guarded builder runs before the handler. In invite_only mode
 * it rejects signed-out callers and signed-in non-members. Platform admins
 * pass even before their seat exists. Public mode lets everyone through except
 * a session that doesn't count as signed in (signedInIdentity).
 */
export async function enforceAccess(ctx: AnyCtx): Promise<void> {
  if (accessMode() !== "invite_only") {
    if (await ctx.auth.getUserIdentity()) await requireIdentity(ctx);
    return;
  }
  const identity = await requireIdentity(ctx);
  const resolved = await resolveCaller(ctx, identity);
  if (!resolved.role && !resolved.platformAdmin) {
    throw membershipError("NOT_A_MEMBER");
  }
}

/** Marks a function built by a guarded builder; the coverage test reads it. */
export const GUARD_MARKER = "__membershipGuarded";

function markGuarded<T extends object>(registered: T): T {
  Object.defineProperty(registered, GUARD_MARKER, { value: true });
  return registered;
}

export function isGuarded(registered: unknown): boolean {
  return (
    (typeof registered === "object" || typeof registered === "function") &&
    registered !== null &&
    (registered as unknown as Record<string, unknown>)[GUARD_MARKER] === true
  );
}

const HTTP_DENIED_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Cache-Control": "no-cache, no-transform",
  "Content-Type": "application/x-ndjson; charset=utf-8",
  Vary: "Origin",
} as const;

/** The gate for HTTP actions: null to proceed, or the refusal to send. */
export async function httpAccessDenied(ctx: ActionCtx): Promise<Response | null> {
  try {
    await enforceAccess(ctx);
    return null;
  } catch (error) {
    const data = error instanceof ConvexError ? error.data : null;
    const code =
      data && typeof data === "object" && "code" in data ? String(data.code) : null;
    if (code !== "NOT_SIGNED_IN" && code !== "NOT_A_MEMBER" && code !== "FORBIDDEN") {
      throw error;
    }
    const message = (data as { message: string }).message;
    return new Response(`${JSON.stringify({ t: "error", code, message })}\n`, {
      status: code === "NOT_SIGNED_IN" ? 401 : 403,
      headers: HTTP_DENIED_HEADERS,
    });
  }
}

// --- Guarded builders --------------------------------------------------------

/* Drop-in replacements for the builders in _generated/server and
   convex/server, with identical types. Modules import these instead, and
   tests/membershipCoverage.test.ts fails on any public function built
   another way unless membership/publicAllowlist.ts names it. */

type AnyDefinition =
  | ((ctx: any, args: any) => any)
  | { handler: (ctx: any, args: any) => any; [key: string]: unknown };

function guardDefinition(definition: AnyDefinition) {
  const def =
    typeof definition === "function" ? { handler: definition } : definition;
  const inner = def.handler;
  return {
    ...def,
    handler: async (ctx: AnyCtx, args: unknown) => {
      await enforceAccess(ctx);
      return await inner(ctx, args);
    },
  };
}

export const query = ((definition: AnyDefinition) =>
  markGuarded(baseQuery(guardDefinition(definition) as never))) as typeof baseQuery;
export const mutation = ((definition: AnyDefinition) =>
  markGuarded(
    baseMutation(guardDefinition(definition) as never),
  )) as typeof baseMutation;
/** Preferences and other personal settings must not enroll the caller.
 * Unlike the default mutation gate, require a real seat in either mode. */
export const existingSeatMutation = ((definition: AnyDefinition) => {
  const def = typeof definition === "function" ? { handler: definition } : definition;
  return markGuarded(baseMutation({
    ...def,
    handler: async (ctx: MutationCtx, args: unknown) => {
      const identity = await requireIdentity(ctx);
      if (!(await activeMembershipFor(ctx, identity.subject))) {
        throw membershipError("NOT_A_MEMBER");
      }
      return await def.handler(ctx, args);
    },
  } as never));
}) as typeof baseMutation;

export const action = ((definition: AnyDefinition) =>
  markGuarded(baseAction(guardDefinition(definition) as never))) as typeof baseAction;
/** An action that reads something before the caller is let in, and hands it to
 * its handler. If their access ends after they're let in, even for a moment,
 * whatever ending it changed no longer matches what was read. */
export function actionAfterReading<Args extends PropertyValidators, Read, Result>({
  args: validators,
  read,
  handler,
}: {
  args: Args;
  read: (ctx: ActionCtx, args: ObjectType<Args>) => Promise<Read>;
  handler: (ctx: ActionCtx, args: ObjectType<Args>, before: Read) => Promise<Result>;
}) {
  return markGuarded(baseAction({
    args: validators,
    handler: async (ctx: ActionCtx, args: unknown) => {
      const before = await read(ctx, args as ObjectType<Args>);
      await enforceAccess(ctx);
      return await handler(ctx, args as ObjectType<Args>, before);
    },
  } as never)) as RegisteredAction<"public", ObjectType<Args>, Promise<Result>>;
}
export const queryGeneric = ((definition: AnyDefinition) =>
  markGuarded(
    baseQueryGeneric(guardDefinition(definition) as never),
  )) as typeof baseQueryGeneric;
export const mutationGeneric = ((definition: AnyDefinition) =>
  markGuarded(
    baseMutationGeneric(guardDefinition(definition) as never),
  )) as typeof baseMutationGeneric;
export const actionGeneric = ((definition: AnyDefinition) =>
  markGuarded(
    baseActionGeneric(guardDefinition(definition) as never),
  )) as typeof baseActionGeneric;

type HttpHandler = (ctx: ActionCtx, request: Request) => Promise<Response>;

function guardHttp(handler: HttpHandler): HttpHandler {
  return async (ctx, request) => {
    const denied = await httpAccessDenied(ctx);
    return denied ?? (await handler(ctx, request));
  };
}

export const httpAction = ((handler: HttpHandler) =>
  markGuarded(baseHttpAction(guardHttp(handler)))) as typeof baseHttpAction;
