import { APICallError, RetryError } from "ai";

import { internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import type { ActionCtx } from "../_generated/server";
import { usesSharedReplyBalance } from "../billing/replyHolds";
import type { ModelRoute } from "../inference/modelRoute";
import { loadSavedKey, modelKeySentinel, pickOpenRouterKey } from "../modelKeys/resolve";
import { confirmOpenRouterKey } from "./check";
import {
  resolveBoundWorkspaceKey,
  resolveWorkspaceModelKey,
  workspaceKeyFailureMessage,
  type BoundStop,
  type WorkspaceKeyProblem,
} from "./resolve";
import { companyKeyOn } from "./switch";
import type { CompanyKeyFunding } from "./tables";
import { openWorkspaceKey } from "./vault";

/* Which OpenRouter key a reply a member asked for runs on.
   1. their own key, if they have one that works, or one that failed (a failed
      own key does not move to the company key);
   2. else the company's key, when the switch is on and they have a seat;
   3. else the deployment key (credits), then the add-a-key prompt (free is
      the deployment key with no paid balance, decided later in the stream).
   A company key that does not work stops the reply. It does not fall through
   to credits or free. Titles, compaction, voice and locked chats do not call
   this. */

export type ReplyKeyDecision =
  | { outcome: "use"; route: Extract<ModelRoute, { kind: "openrouter" }> }
  | { outcome: "stop"; content: string };

function deploymentKey(): string | undefined {
  return process.env.OPENROUTER_API_KEY || undefined;
}

const SWITCHED_OFF = "The workspace key is switched off, so this reply was not sent.";
const REMOVED = "The workspace key was removed, so this reply was not sent.";
const REPLACED = "The workspace key was replaced, so this reply was not sent.";
const LEFT = "You are no longer in the workspace this reply was sent from, so it was not sent.";

function deploymentRoute(): ReplyKeyDecision {
  const picked = pickOpenRouterKey({ userKey: null, deploymentKey: deploymentKey() });
  if (!picked.ok) return { outcome: "stop", content: modelKeySentinel(picked.problem) };
  return { outcome: "use", route: { kind: "openrouter", apiKey: picked.apiKey, source: picked.source } };
}

function stopContent(reason: BoundStop): string {
  if (reason === "left") return LEFT;
  if (reason === "off") return SWITCHED_OFF;
  if (reason === "rotated") return REPLACED;
  return REMOVED;
}

/** Whether a bound reply may still spend the credential it already opened.
 *  The same query as route selection: the seat, the row, and that the row's
 *  cipher is still the one this request holds. The cipher is not opened, and
 *  a replace does not hand back the new one. A paid dispatch asks this again.
 *  Route selection is not enough. */
export async function authorizeBoundSpend(
  ctx: Pick<ActionCtx, "runQuery">,
  binding: {
    userId: string;
    workspaceId: Id<"workspaces">;
    keyId: Id<"workspaceModelKeys">;
    keyCipher: string;
  },
): Promise<{ ok: true } | { ok: false; content: string }> {
  const read = await ctx.runQuery(internal.workspaceModelKeys.manage.boundKeyForReply, {
    userId: binding.userId,
    id: binding.keyId,
    workspaceId: binding.workspaceId,
    expectedCipher: binding.keyCipher,
  });
  if (read.outcome === "open") return { ok: true };
  return { ok: false, content: stopContent(read.reason) };
}

/** The row a send already chose. The row stays the payer, but it is opened
 *  only while the person still has a seat in that workspace. A seat that
 *  ended, or a seat in another workspace, stops the reply. It does not move
 *  to the new workspace's key, or to credits. */
async function resolveChosenCompanyKey(
  ctx: ActionCtx,
  userId: string,
  funding: { workspaceId: Id<"workspaces">; keyId: Id<"workspaceModelKeys"> },
): Promise<ReplyKeyDecision> {
  const company = await resolveBoundWorkspaceKey(ctx, { userId, ...funding });
  if (company.outcome === "unauthorized") return { outcome: "stop", content: stopContent(company.reason) };
  if (company.outcome === "use") return { outcome: "use", route: company.route };
  if (company.outcome === "fail") {
    return { outcome: "stop", content: workspaceKeyFailureMessage(company.problem) };
  }
  return { outcome: "stop", content: REMOVED };
}

/** Load and decide. funding is the choice stored with the message: a row,
 *  null (an explicit no, including Use FES AI, which does not choose again),
 *  or absent (a path that did not store one, which still resolves now).
 *  Does not open the company cipher when the person has their own OpenRouter
 *  key saved, unless the send already chose the company row. */
export async function resolveReplyKey(
  ctx: ActionCtx,
  userId: string,
  funding?: CompanyKeyFunding,
): Promise<ReplyKeyDecision> {
  if (funding) return resolveChosenCompanyKey(ctx, userId, funding);

  const saved = await loadSavedKey(ctx, userId, "openrouter");
  if (saved) {
    const picked = pickOpenRouterKey({ userKey: saved, deploymentKey: deploymentKey() });
    if (!picked.ok) return { outcome: "stop", content: modelKeySentinel(picked.problem) };
    return { outcome: "use", route: { kind: "openrouter", apiKey: picked.apiKey, source: picked.source } };
  }

  if (funding === null) return deploymentRoute();

  const company = await resolveWorkspaceModelKey(ctx, userId);
  if (company.outcome === "fail") {
    return { outcome: "stop", content: workspaceKeyFailureMessage(company.problem) };
  }
  if (company.outcome === "use") return { outcome: "use", route: company.route };
  return deploymentRoute();
}

/** A company key is not the shared balance. False skips the hold and the
 *  charge, the same as a personal key. The billing file names "workspace"
 *  in its own pull request; this answers the same way without editing it. */
export function sharedReplyBalance(route: ModelRoute): boolean {
  if (route.kind !== "openrouter") return usesSharedReplyBalance(route);
  if (route.source === "workspace") return false;
  return usesSharedReplyBalance({ kind: "openrouter", source: route.source });
}

function isUnauthorized(error: unknown): boolean {
  const last = RetryError.isInstance(error) ? error.lastError : error;
  return APICallError.isInstance(last) && last.statusCode === 401;
}

export type CompanyKeyBinding = {
  workspaceId: Id<"workspaces">;
  keyId: Id<"workspaceModelKeys">;
  keyCipher: string;
  apiKey: string;
};

/** A company key the provider turned down partway through the reply. Marks
 *  the row the reply was sent on, never the member's current seat and never
 *  another workspace that happens to hold the same secret. Null when the
 *  failure was something else, or that row's cipher is no longer the key
 *  that was sent. */
export async function workspaceKeyRefused(
  ctx: ActionCtx,
  { error, binding }: { error: unknown; binding: CompanyKeyBinding },
): Promise<string | null> {
  if (!isUnauthorized(error)) return null;
  const say = (kind: WorkspaceKeyProblem) => workspaceKeyFailureMessage(kind);
  if (!companyKeyOn()) return say("unreadable");
  let opened: string;
  try {
    opened = await openWorkspaceKey(binding.workspaceId, "openrouter", binding.keyCipher);
  } catch {
    return say("unreadable");
  }
  if (opened !== binding.apiKey) return null;
  const check = await confirmOpenRouterKey(binding.apiKey);
  if (check === "valid") return null;
  const answered = check !== "unreachable";
  await ctx.runMutation(internal.workspaceModelKeys.manage.recordCheck, {
    id: binding.keyId,
    keyCipher: binding.keyCipher,
    workspaceId: binding.workspaceId,
    refusedAt: Date.now(),
    ...(answered ? { status: "invalid" as const } : {}),
  });
  return say(check === "invalid" ? "invalid" : "unverified");
}
