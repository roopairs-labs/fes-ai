"use client";

import type { ReactNode } from "react";
import { usePathname } from "next/navigation";
import { MODULES, type ModuleKey } from "@/lib/module-preferences";
import { useWorkspaceModules } from "@/lib/workspace-modules";
import { TeamPageFrame } from "./team/team-parts";

/** The shell retains its last page behind chat. A protected page must not
 *  run its queries off-route or while its workspace grant is unknown. */
export function WorkspaceModulePage({ module, children, blockedContent }: {
  module: ModuleKey;
  children: ReactNode;
  blockedContent?: ReactNode;
}) {
  const pathname = usePathname();
  const access = useWorkspaceModules();
  if (pathname !== `/${module}`) return null;
  if (access.kind === "ready" && access[module]) return children;
  const title = MODULES[module].label;
  const message = access.kind === "loading"
    ? "Checking your workspace access…"
    : access.kind === "unavailable"
      ? "Couldn't check your access. Refresh to try again or ask your workspace admin for help."
      : `Ask your workspace admin for access to ${title}.`;
  return (
    <TeamPageFrame title={title} description={message}>
      {access.kind !== "loading" && blockedContent}
    </TeamPageFrame>
  );
}
