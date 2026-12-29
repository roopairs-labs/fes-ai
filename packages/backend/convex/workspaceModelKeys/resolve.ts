import { internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import type { ActionCtx } from "../_generated/server";
import { confirmOpenRouterKey } from "./check";
import type { ModelKeyStatus } from "../modelKeys/tables";
import { companyKeyOn } from "./switch";
import { openWorkspaceKey } from "./vault";

/* Which key serves a reply a member asked for, after their own key is absent.
   Not used for titles, compaction, voice or locked chats.
   skip: switch off, no active seat, or no company key. The caller continues
   to credits, then free.
   use: run the reply on this OpenRouter key. The route carries the workspace
   and the key row it was opened from, so a later refusal marks that row.
   fail: a key was there and did not work. Tell the person and stop. Do not
   move to credits or free. */

const RECHECK_INVALID_AFTER_MS = 60_000;

export type WorkspaceKeyProblem = "invalid" | "unverified" | "unreadable";

export type WorkspaceKeyRoute = {
  kind: "openrouter";
  apiKey: string;
  source: "workspace";
  workspaceId: Id<"workspaces">;
  keyId: Id<"workspaceModelKeys">;
  keyCipher: string;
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

function use(apiKey: string, row: ReplyRow): WorkspaceKeyDecision {
  return {
    outcome: "use",
    route: {
      kind: "openrouter",
      apiKey,
      source: "workspace",
      workspaceId: row.workspaceId,
      keyId: row._id,
      keyCipher: row.keyCipher,
    },
  };
}

/** Open this row and decide. skip only when the switch turns off before the
 *  cipher is read. The caller that already chose this row must not treat
 *  skip as credits. */
async function decideRow(ctx: ActionCtx, row: ReplyRow): Promise<WorkspaceKeyDecision> {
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

  if (row.status === "valid") return use(apiKey, row);

  const check = await confirmOpenRouterKey(apiKey);
  const answered = check !== "unreachable";
  await ctx.runMutation(internal.workspaceModelKeys.manage.recordCheck, {
    id: row._id,
    keyCipher: row.keyCipher,
    workspaceId: row.workspaceId,
    ...(answered ? { status: check } : {}),
  });
  if (check === "valid") return use(apiKey, row);
  return { outcome: "fail", problem: check === "invalid" ? "invalid" : "unverified" };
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
  return decideRow(ctx, row);
}

export type BoundStop = "left" | "off" | "gone" | "rotated";

/** The row a send already chose. The seat in that workspace and the row
 *  read are one query. unauthorized, and the cipher is not opened, when
 *  that seat is gone, the switch is off, or the row is missing. */
export async function resolveBoundWorkspaceKey(
  ctx: ActionCtx,
  binding: { userId: string; workspaceId: Id<"workspaces">; keyId: Id<"workspaceModelKeys"> },
): Promise<WorkspaceKeyDecision | { outcome: "unauthorized"; reason: BoundStop }> {
  const read = await ctx.runQuery(internal.workspaceModelKeys.manage.boundKeyForReply, {
    userId: binding.userId,
    id: binding.keyId,
    workspaceId: binding.workspaceId,
  });
  if (read.outcome === "stop") return { outcome: "unauthorized", reason: read.reason };
  if (!companyKeyOn()) return { outcome: "unauthorized", reason: "off" };
  return decideRow(ctx, {
    _id: binding.keyId,
    workspaceId: binding.workspaceId,
    keyCipher: read.keyCipher,
    status: read.status,
    verifiedAt: read.verifiedAt,
  });
}
