import type {
  FunctionReference,
  FunctionReturnType,
  OptionalRestArgs,
} from "convex/server";

import type { ActionCtx } from "../_generated/server";
import { retryTransient, type RetryOptions } from "./transient";
import { wholeText } from "./wholeText";

type MutationReference = FunctionReference<"mutation", "public" | "internal">;

/**
 * Convex actions can launch tool handlers concurrently. If those handlers all
 * patch the same assistant message, their mutations race and pay for automatic
 * OCC retries. Keep the action's writes in launch order while preserving each
 * caller's own result and error. A mutation that hit Convex's 1 s limit
 * committed nothing, so it is retried a couple of times before its caller
 * sees the error (transient.ts). The model's text can be cut anywhere on its
 * way here, so each write goes out without half an emoji (wholeText.ts).
 */
export function createMutationQueue(
  ctx: Pick<ActionCtx, "runMutation">,
  retry: Pick<RetryOptions, "sleep"> = {},
) {
  let tail: Promise<unknown> = Promise.resolve();

  return function runQueuedMutation<Mutation extends MutationReference>(
    mutation: Mutation,
    ...args: OptionalRestArgs<Mutation>
  ): Promise<FunctionReturnType<Mutation>> {
    const result = tail.then(() =>
      retryTransient(() => ctx.runMutation(mutation, ...wholeText(args)), retry),
    );
    tail = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  };
}
