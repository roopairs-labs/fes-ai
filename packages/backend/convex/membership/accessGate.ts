import { ConvexError } from "convex/values";

import { internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import type { ActionCtx } from "../_generated/server";
import { retryTransient } from "../inference/transient";

/* The one access gate for deferred provider work: chat model steps and
   their retries (gatedFetch), image paints, MCP dispatch, memory uploads,
   compaction and titles. Each allowed() is a fresh read of the seat
   (membership/turnAccess:stillAllowed), shared by callers that ask at the
   same moment. There is no time-based cache, so no answer outlives a
   denial; once denied the gate stays denied and onDenied fires once.
   A read that fails counts as a denial. Writes are guarded separately,
   inside each write mutation's own transaction. */

export class AccessEndedError extends Error {
  constructor() {
    super("Access to FES AI has ended for this user.");
    this.name = "AccessEndedError";
  }
}

export type AccessGate = {
  /** Re-reads access now. False forever after the first denial. */
  allowed(): Promise<boolean>;
  /** Ends access for this gate without a read (another check saw it). */
  deny(): void;
  readonly denied: boolean;
};

export function createAccessGate(
  check: () => Promise<boolean>,
  { onDenied }: { onDenied?: () => void } = {},
): AccessGate {
  let denied = false;
  let pending: Promise<boolean> | null = null;
  const deny = () => {
    if (denied) return;
    denied = true;
    onDenied?.();
  };
  return {
    get denied() {
      return denied;
    },
    deny,
    async allowed() {
      if (denied) return false;
      if (!pending) {
        const read = check().catch(() => false);
        pending = read;
        void read.finally(() => {
          if (pending === read) pending = null;
        });
      }
      const ok = await pending;
      if (!ok) deny();
      return ok && !denied;
    },
  };
}

/** The read behind a gate: membership/turnAccess:stillAllowed for one user. */
export function stillAllowedCheck(
  ctx: Pick<ActionCtx, "runQuery">,
  userId: string,
  billingWorkspaceId?: Id<"workspaces">,
  streamId?: string,
): () => Promise<boolean> {
  return () =>
    retryTransient(() =>
      ctx.runQuery(internal.membership.turnAccess.stillAllowed, { userId, billingWorkspaceId, streamId }),
    );
}

export function accessGateFor(
  ctx: Pick<ActionCtx, "runQuery">,
  userId: string,
  options?: {
    onDenied?: () => void;
    billingWorkspaceId?: Id<"workspaces">;
    /** The reply this is for. */
    streamId?: string;
  },
): AccessGate {
  return createAccessGate(stillAllowedCheck(ctx, userId, options?.billingWorkspaceId, options?.streamId), options);
}

/**
 * A fetch for a provider client that asks the gate before every request,
 * so each model step and each SDK retry is checked at dispatch.
 */
export function gatedFetch(gate: AccessGate): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (!(await gate.allowed())) throw new AccessEndedError();
    return await globalThis.fetch(input, init);
  }) as typeof fetch;
}

/** The gate's own error, or the coded NOT_A_MEMBER from a guarded write. */
export function isAccessDenial(error: unknown): boolean {
  if (error instanceof AccessEndedError) return true;
  if (error instanceof ConvexError) {
    const data = error.data as { code?: unknown } | null;
    return typeof data === "object" && data !== null && data.code === "NOT_A_MEMBER";
  }
  return false;
}
