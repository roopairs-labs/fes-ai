"use client";

import { useEffect, useMemo } from "react";
import { useQueries, type RequestForQueries } from "convex/react";
import { api } from "@whirl/backend/convex/_generated/api";

import { forgetOldKey, useOpenThreadIds } from "./keyring";
import type { ThreadLock } from "./thread-lock";

/**
 * Forgets a chat's key once it doesn't open the chat's lock any more. Another
 * tab or device can take the lock off, or put on a new one with a new
 * password. This tab then asks for that password, instead of showing messages
 * it can't open and sealing new ones nobody else can.
 *
 * One small subscription for each chat open in this tab, so few at a time.
 */
export function useForgetOldKeys() {
  const openIds = useOpenThreadIds();
  const requests = useMemo<RequestForQueries>(
    () =>
      Object.fromEntries(
        [...openIds].map((threadId) => [threadId, { query: api.lockedThreads.lockFor, args: { threadId } }]),
      ),
    [openIds],
  );
  const locks: Record<string, ThreadLock | null | Error | undefined> = useQueries(requests);

  useEffect(() => {
    for (const [threadId, current] of Object.entries(locks)) {
      // Still loading, or the read failed. Neither says the lock changed.
      if (current === undefined || current instanceof Error) continue;
      forgetOldKey(threadId, current?.lock.salt ?? null);
    }
  }, [locks]);
}
