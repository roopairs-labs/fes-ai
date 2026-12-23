"use client";

import { useAction, useConvexAuth, useMutation, useQuery } from "convex/react";

import { api } from "@whirl/backend/convex/_generated/api";

/* The signed-in user's own OpenRouter key, as Settings > Models sees it:
   last4 and status only. The key itself goes up once, on save, and never
   comes back down (convex/modelKeys/manage.ts). */

const PROVIDER = { provider: "openrouter" } as const;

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
