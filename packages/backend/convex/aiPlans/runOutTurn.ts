import { internal } from "../_generated/api";
import type { ActionCtx } from "../_generated/server";
import { bestEffort } from "../inference/bestEffort";
import type { ModelRoute } from "../inference/modelRoute";
import type { ReplyAttempt } from "../inference/replyAttempt";
import { isOutOfMoney } from "../modelKeys/plainRefusals";
import { resolveOpenRouterKey, savedKeyProblem, type ResolvedModelKey } from "../modelKeys/resolve";
import { planProblemOf } from "./chat";
import type { ConnectionRef, SwitchedReply } from "./tables";

/* The running turn's side of runOut.ts. */

/** Whether a stream part is the reply getting under way: some text, some
 *  thinking to show, or a tool. After that it stays where it is. */
export function startsReply(part: { type: string; text?: string }, showsThinking: boolean): boolean {
  switch (part.type) {
    case "text-delta":
      return Boolean(part.text);
    case "reasoning-start":
      return showsThinking;
    case "tool-input-start":
    case "tool-call":
      return true;
    default:
      return false;
  }
}

/** The plan or key that has nothing left. Null for every other failure. */
function ranOutOf(route: ModelRoute, error: unknown): ConnectionRef | null {
  if (route.kind === "plan" && planProblemOf(error) === "limit_reached") {
    return { kind: "plan", provider: route.provider };
  }
  if (route.kind === "key" && isOutOfMoney(error)) {
    return { kind: "key", provider: route.model.provider };
  }
  return null;
}

/** For a reply that failed before it got under way. When it moves, the run that
 *  failed can't write to it any more. */
export async function moveIfRanOut(
  ctx: Pick<ActionCtx, "runMutation">,
  { route, error, ...reply }: ReplyAttempt & {
    userName?: string;
    route: ModelRoute;
    error: unknown;
  },
): Promise<void> {
  const ranOut = ranOutOf(route, error);
  if (!ranOut) return;
  await bestEffort("reply move", ctx.runMutation(internal.aiPlans.runOut.move, { ...reply, ranOut }));
}

/** The OpenRouter key for a reply. One that moved to credits runs on FES AI's
 *  key only, and one that moved to their own key never runs on ours. */
export async function openRouterKeyFor(
  ctx: ActionCtx,
  userId: string,
  movedTo: SwitchedReply["to"] | undefined,
): Promise<ResolvedModelKey> {
  if (movedTo?.kind === "credits") return await resolveOpenRouterKey(ctx, null);
  const key = await resolveOpenRouterKey(ctx, userId);
  if (movedTo?.provider === "openrouter" && key.ok && key.source !== "user") {
    return { ok: false, problem: (await savedKeyProblem(ctx, userId)) ?? "key_gone" };
  }
  return key;
}
