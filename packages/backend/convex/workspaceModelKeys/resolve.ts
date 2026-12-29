import { internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import type { ActionCtx } from "../_generated/server";
import { checkOpenRouterKey } from "../modelKeys/openrouter";
import type { ModelKeyStatus } from "../modelKeys/tables";
import { companyKeyOn } from "./switch";
import { openWorkspaceKey } from "./vault";

/* Which key serves a reply a member asked for, after their own key is absent.
   Not used for titles, compaction, voice or locked chats.
   skip: switch off, no active seat, or no company key. The caller continues
   to credits, then free.
   use: run the reply on this OpenRouter key. The route is
   { kind: "openrouter", apiKey, source: "workspace" }.
   fail: a key was there and did not work. Tell the person and stop. Do not
   move to credits or free. */

const RECHECK_INVALID_AFTER_MS = 60_000;

export type WorkspaceKeyProblem = "invalid" | "unverified" | "unreadable";

export type WorkspaceKeyRoute = {
  kind: "openrouter";
  apiKey: string;
  source: "workspace";
};

export type WorkspaceKeyDecision =
  | { outcome: "skip" }
  | { outcome: "use"; route: WorkspaceKeyRoute }
  | { outcome: "fail"; problem: WorkspaceKeyProblem };

const FAILURE: Record<WorkspaceKeyProblem, string> = {
  invalid: "The workspace key was turned down. Ask an admin to update it in Settings.",
  unverified: "The workspace key could not be checked. Ask an admin to check it in Settings.",
  unreadable: "The workspace key can't be read anymore. Ask an admin to paste it again in Settings.",
};

export function workspaceKeyFailureMessage(problem: WorkspaceKeyProblem): string {
  return FAILURE[problem];
}

export const WORKSPACE_KEY_SENTINEL_PREFIX = "__WORKSPACE_KEY__:";

export function workspaceKeySentinel(problem: WorkspaceKeyProblem): string {
  return `${WORKSPACE_KEY_SENTINEL_PREFIX}${problem}`;
}

type ReplyRow = {
  _id: Id<"workspaceModelKeys">;
  workspaceId: Id<"workspaces">;
  keyCipher: string;
  status: ModelKeyStatus;
  verifiedAt?: number;
};

function use(apiKey: string): WorkspaceKeyDecision {
  return { outcome: "use", route: { kind: "openrouter", apiKey, source: "workspace" } };
}

/** Load and decide. The switch is checked before the table is read, and
 *  again immediately before the cipher is opened. */
export async function resolveWorkspaceModelKey(
  ctx: ActionCtx,
  userId: string,
): Promise<WorkspaceKeyDecision> {
  if (!companyKeyOn()) return { outcome: "skip" };
  const row: ReplyRow | null = await ctx.runQuery(internal.workspaceModelKeys.manage.keyForReply, {
    userId,
  });
  if (!companyKeyOn() || !row) return { outcome: "skip" };

  const checkedAgo = Date.now() - (row.verifiedAt ?? 0);
  if (row.status === "invalid" && checkedAgo < RECHECK_INVALID_AFTER_MS) {
    return { outcome: "fail", problem: "invalid" };
  }

  let apiKey: string;
  try {
    if (!companyKeyOn()) return { outcome: "skip" };
    apiKey = await openWorkspaceKey(row.workspaceId, "openrouter", row.keyCipher);
  } catch {
    console.error("workspace_model_key_unreadable", { workspaceId: row.workspaceId });
    return { outcome: "fail", problem: "unreadable" };
  }

  if (row.status === "valid") return use(apiKey);

  const check = await checkOpenRouterKey(apiKey);
  const answered = check !== "unreachable";
  await ctx.runMutation(internal.workspaceModelKeys.manage.recordCheck, {
    id: row._id,
    keyCipher: row.keyCipher,
    ...(answered ? { status: check } : {}),
  });
  if (check === "valid") return use(apiKey);
  return { outcome: "fail", problem: check === "invalid" ? "invalid" : "unverified" };
}
