"use client";

import { useState } from "react";
import { useAction, useConvexAuth, useMutation } from "convex/react";

import { api } from "@whirl/backend/convex/_generated/api";
import type { ModelKeySettings } from "@whirl/backend/convex/modelKeys/manage";
import { KEY_PROVIDERS } from "@whirl/backend/convex/modelKeys/providers";
import type { ModelKeyProvider } from "@whirl/backend/convex/modelKeys/tables";
import { useQueryResult } from "@/lib/use-optional-query";

/* The signed-in user's own key with one provider, as Settings > Models sees
   it: last4 and status only. The key itself goes up once, on save, and never
   comes back down (convex/modelKeys/manage.ts). */

/** Whether chat is stuck until this person does something about their key:
 *  the saved one isn't working, or there's no key at all to chat with. A paused
 *  one is how they wanted it, unless nothing else can answer. */
export function modelKeyNeedsPerson({
  key,
  deploymentKey,
}: ModelKeySettings): boolean {
  if (!key || key.paused) return !deploymentKey;
  return key.status !== "valid";
}

export function useModelKey(provider: ModelKeyProvider = "openrouter") {
  const { isAuthenticated } = useConvexAuth();
  /* A failed request stops asking until `retry`: the answer to a request
     that's still open would be the same failure. */
  const [failed, setFailed] = useState(false);
  const request = useQueryResult(
    api.modelKeys.manage.settings,
    isAuthenticated && !failed ? { provider } : "skip",
    `${KEY_PROVIDERS[provider].name} key`,
  );
  if (request.failed && !failed) setFailed(true);
  const save = useAction(api.modelKeys.manage.save);
  const recheck = useAction(api.modelKeys.manage.recheck);
  const remove = useMutation(api.modelKeys.manage.remove);
  const setPaused = useMutation(api.modelKeys.manage.setPaused);

  return {
    settings: request.data,
    failed,
    retry: () => setFailed(false),
    saveKey: (apiKey: string) => save({ provider, apiKey }),
    recheckKey: () => recheck({ provider }),
    removeKey: () => remove({ provider }),
    setKeyPaused: (paused: boolean) => setPaused({ provider, paused }),
  };
}

/** The server's words when a call failed over the OpenRouter key
 *  (convex/modelKeys/resolve.ts), or null for any other error. The way out is
 *  Settings > Models: trying again only fails again. */
export function modelKeyErrorMessage(error: unknown): string | null {
  const data = (error as { data?: { code?: unknown; message?: unknown } } | null)?.data;
  return data?.code === "MODEL_KEY" && typeof data.message === "string" ? data.message : null;
}
