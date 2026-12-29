"use client";

import { useState } from "react";
import { useConvexAuth } from "convex/react";

import { api } from "@whirl/backend/convex/_generated/api";
import type { ModelKeyStatus } from "@whirl/backend/convex/modelKeys/tables";
import { useQueryResult } from "@/lib/use-optional-query";

/** Why chats don't use the key someone saved. Each works as a sentence, or
 *  with ", so" after it. */
export const KEY_TROUBLE: Record<Exclude<ModelKeyStatus, "valid"> | "paused" | "workspace_off", string> = {
  invalid: "OpenRouter turned your key down",
  unverified: "We haven't been able to check your OpenRouter key yet",
  paused: "Your OpenRouter key is paused",
  workspace_off: "Your workspace turned off using your own key",
};

/** What's wrong with the signed-in user's saved OpenRouter key, for places
 *  that would otherwise ask them to add one. Null when there's no key or it
 *  works, undefined until that's known. Only asks while `wanted`. */
export function useKeyTrouble(wanted = true): string | null | undefined {
  const { isLoading, isAuthenticated } = useConvexAuth();
  /* A failed request stops asking. While one is open, "Try again" in Settings >
     Models would get the same failure back. */
  const [failed, setFailed] = useState(false);
  const { data, failed: failedNow } = useQueryResult(
    api.modelKeys.manage.settings,
    wanted && isAuthenticated && !failed ? { provider: "openrouter" } : "skip",
    "OpenRouter key trouble",
  );
  if (failedNow && !failed) setFailed(true);
  if (!wanted || failed || (!isLoading && !isAuthenticated)) return null;
  if (data === undefined) return undefined;
  if (data?.workspaceOff) return KEY_TROUBLE.workspace_off;
  if (data?.key?.paused) return KEY_TROUBLE.paused;
  const status = data?.key?.status;
  return status && status !== "valid" ? KEY_TROUBLE[status] : null;
}
