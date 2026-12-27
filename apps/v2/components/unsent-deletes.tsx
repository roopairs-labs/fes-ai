"use client";

import { useEffect } from "react";
import { useAuth } from "@clerk/nextjs";
import { useConvex, useConvexAuth } from "convex/react";
import { api } from "@whirl/backend/convex/_generated/api";
import type { Id } from "@whirl/backend/convex/_generated/dataModel";

import { resumeDeletes } from "@/lib/toasts";

/* Finishes the chat deletes this person's last visit was left on. Renders
   nothing. */
export function UnsentDeletes() {
  const { userId } = useAuth();
  const { isAuthenticated } = useConvexAuth();
  const convex = useConvex();

  useEffect(() => {
    if (!userId || !isAuthenticated) return;
    resumeDeletes({
      userId,
      errorMessage: "Couldn't finish deleting a chat. It's back in your list.",
      /* The first try may have got through after all, or another tab may be
         finishing the same one. */
      commit: async (id) => {
        const threadId = id as Id<"threads">;
        const exists = () => convex.query(api.threads.existsForCurrentUser, { threadId });
        if (!(await exists())) return;
        await convex.mutation(api.threads.deleteThread, { threadId }).catch(async (error) => {
          if (await exists()) throw error;
        });
      },
    });
  }, [userId, isAuthenticated, convex]);

  return null;
}
