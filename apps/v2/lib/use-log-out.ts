"use client";

import { useClerk } from "@clerk/nextjs";

import { showToast } from "@/lib/toasts";

/** Logs out, and says so when that didn't work and you're still signed in. */
export function useLogOut() {
  const { signOut } = useClerk();
  return () => {
    signOut().catch(() =>
      showToast("Couldn't log you out. Check your connection and try again."),
    );
  };
}
