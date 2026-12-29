"use client";

import { useState } from "react";
import { useAction, useConvexAuth, useMutation } from "convex/react";

import { api } from "@whirl/backend/convex/_generated/api";
import { useQueryResult } from "@/lib/use-optional-query";

/* The workspace's own OpenRouter key, as Settings > Workspace sees it.
   Owners and admins get the last four characters. The key itself goes up
   once, on save, and never comes back down. */

export function useCompanyKey() {
  const { isAuthenticated } = useConvexAuth();
  /* A failed request stops asking until `retry`: the answer to a request
     that's still open would be the same failure. */
  const [failed, setFailed] = useState(false);
  const request = useQueryResult(
    api.workspaceModelKeys.manage.settings,
    isAuthenticated && !failed ? {} : "skip",
    "Workspace key",
  );
  if (request.failed && !failed) setFailed(true);
  const save = useAction(api.workspaceModelKeys.manage.save);
  const recheck = useAction(api.workspaceModelKeys.manage.recheck);
  const remove = useMutation(api.workspaceModelKeys.manage.remove);

  return {
    settings: request.data,
    failed,
    retry: () => setFailed(false),
    saveKey: (apiKey: string) => save({ apiKey }),
    recheckKey: () => recheck({}),
    removeKey: () => remove({}),
  };
}
