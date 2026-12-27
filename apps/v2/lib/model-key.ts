"use client";

import { useAction, useConvexAuth, useMutation, useQuery } from "convex/react";

import { api } from "@whirl/backend/convex/_generated/api";
import type { ModelKeySettings } from "@whirl/backend/convex/modelKeys/manage";

/* The signed-in user's own OpenRouter key, as Settings > Models sees it:
   last4 and status only. The key itself goes up once, on save, and never
   comes back down (convex/modelKeys/manage.ts). */

const PROVIDER = { provider: "openrouter" } as const;

/** Whether chat is stuck until this person does something about their key:
 *  the saved one isn't working, or there's no key at all to chat with. */
export function modelKeyNeedsPerson({
  key,
  deploymentKey,
}: ModelKeySettings): boolean {
  return key ? key.status !== "valid" : !deploymentKey;
}

export function useModelKey() {
  const { isAuthenticated } = useConvexAuth();
  const settings = useQuery(
    api.modelKeys.manage.settings,
    isAuthenticated ? PROVIDER : "skip",
  );
  const save = useAction(api.modelKeys.manage.save);
  const recheck = useAction(api.modelKeys.manage.recheck);
  const remove = useMutation(api.modelKeys.manage.remove);

  return {
    settings,
    saveKey: (apiKey: string) => save({ ...PROVIDER, apiKey }),
    recheckKey: () => recheck(PROVIDER),
    removeKey: () => remove(PROVIDER),
  };
}

/** The server's words when a call failed over the OpenRouter key
 *  (convex/modelKeys/resolve.ts), or null for any other error. The way out is
 *  Settings > Models: trying again only fails again. */
export function modelKeyErrorMessage(error: unknown): string | null {
  const data = (error as { data?: { code?: unknown; message?: unknown } } | null)?.data;
  return data?.code === "MODEL_KEY" && typeof data.message === "string" ? data.message : null;
}
