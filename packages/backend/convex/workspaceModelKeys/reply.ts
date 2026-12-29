import { APICallError, RetryError } from "ai";

import { internal } from "../_generated/api";
import type { ActionCtx } from "../_generated/server";
import { usesSharedReplyBalance } from "../billing/replyHolds";
import type { ModelRoute } from "../inference/modelRoute";
import { loadSavedKey, modelKeySentinel, pickOpenRouterKey } from "../modelKeys/resolve";
import { confirmOpenRouterKey } from "./check";
import {
  resolveWorkspaceModelKey,
  workspaceKeyFailureMessage,
  type WorkspaceKeyProblem,
} from "./resolve";
import { companyKeyOn } from "./switch";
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

/** Load and decide. Does not open the company cipher when the person has
 *  their own OpenRouter key saved. */
export async function resolveReplyKey(ctx: ActionCtx, userId: string): Promise<ReplyKeyDecision> {
  const saved = await loadSavedKey(ctx, userId, "openrouter");
  if (saved) {
    const picked = pickOpenRouterKey({ userKey: saved, deploymentKey: deploymentKey() });
    if (!picked.ok) return { outcome: "stop", content: modelKeySentinel(picked.problem) };
    return { outcome: "use", route: { kind: "openrouter", apiKey: picked.apiKey, source: picked.source } };
  }

  const company = await resolveWorkspaceModelKey(ctx, userId);
  if (company.outcome === "fail") {
    return { outcome: "stop", content: workspaceKeyFailureMessage(company.problem) };
  }
  if (company.outcome === "use") return { outcome: "use", route: company.route };

  const picked = pickOpenRouterKey({ userKey: null, deploymentKey: deploymentKey() });
  if (!picked.ok) return { outcome: "stop", content: modelKeySentinel(picked.problem) };
  return { outcome: "use", route: { kind: "openrouter", apiKey: picked.apiKey, source: picked.source } };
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

/** A company key the provider turned down partway through the reply. Marks
 *  that company row, never the member's own key. Null when the failure was
 *  something else, or the saved key still checks out. */
export async function workspaceKeyRefused(
  ctx: ActionCtx,
  { error, userId, apiKey }: { error: unknown; userId: string; apiKey: string },
): Promise<string | null> {
  if (!isUnauthorized(error)) return null;
  const say = (kind: WorkspaceKeyProblem) => workspaceKeyFailureMessage(kind);
  if (!companyKeyOn()) return say("unreadable");
  const row = await ctx.runQuery(internal.workspaceModelKeys.manage.keyForReply, { userId });
  if (!row) return say("unreadable");
  let opened: string;
  try {
    opened = await openWorkspaceKey(row.workspaceId, "openrouter", row.keyCipher);
  } catch {
    return say("unreadable");
  }
  if (opened !== apiKey) return null;
  const check = await confirmOpenRouterKey(apiKey);
  if (check === "valid") return null;
  const answered = check !== "unreachable";
  await ctx.runMutation(internal.workspaceModelKeys.manage.recordCheck, {
    id: row._id,
    keyCipher: row.keyCipher,
    refusedAt: Date.now(),
    ...(answered ? { status: "invalid" as const } : {}),
  });
  return say(check === "invalid" ? "invalid" : "unverified");
}
