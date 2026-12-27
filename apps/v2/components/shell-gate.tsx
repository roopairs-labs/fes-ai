"use client";

import type { ReactNode } from "react";

import { ThreadsProvider } from "@/lib/threads";
import { AccessGate } from "./team/access-gate-connected";
import { UnsentDeletes } from "./unsent-deletes";

/* The access gate, then the shared sidebar subscription, in that order.
   ThreadsProvider (and every thread query under it) mounts only once `me`
   says the app is open to this user, so a signed-in non-member sees the
   request-access screen with no thread query issued, exactly as before
   pagination. Kept apart from app-shell.tsx so the order is testable. */
export function ShellGate({
  pathname,
  children,
}: {
  pathname: string;
  children: ReactNode;
}) {
  return (
    <AccessGate pathname={pathname}>
      <ThreadsProvider>{children}</ThreadsProvider>
      <UnsentDeletes />
    </AccessGate>
  );
}
