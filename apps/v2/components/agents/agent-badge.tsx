"use client";

import { IconRobotFace } from "@tabler/icons-react";
import { useConvexAuth } from "convex/react";

import { api } from "@whirl/backend/convex/_generated/api";
import type { Id } from "@whirl/backend/convex/_generated/dataModel";
import { TOOLBAR_PILL_CLASS } from "@/components/thread/toolbar-pill";
import { permissionLabel } from "@/lib/agents";
import { useOptionalQuery } from "@/lib/use-optional-query";
import { useView } from "@/lib/view";

/* The open chat's agent, in the thread header. Clicking it opens the Agents
   page. Nothing renders for a chat with no agent. */

export function AgentBadgeView({
  name,
  mode,
  onClick,
}: {
  name: string;
  mode: "read_only" | "ask_before_actions";
  onClick?: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={`Running as ${name} (${permissionLabel(mode)})`}
      aria-label={`Running as ${name}, ${permissionLabel(mode)}`}
      className={TOOLBAR_PILL_CLASS}
    >
      <IconRobotFace size={15} stroke={1.9} />
      <span className="max-w-[10rem] truncate text-foreground">{name}</span>
    </button>
  );
}

export function AgentBadge({ threadId }: { threadId: string }) {
  const { isAuthenticated } = useConvexAuth();
  const { openAgents } = useView();
  const agent = useOptionalQuery(
    api.agents.threadAgent,
    isAuthenticated ? { threadId: threadId as Id<"threads"> } : "skip",
    "Chat agent",
  );
  if (!agent) return null;
  return <AgentBadgeView name={agent.name} mode={agent.mode} onClick={openAgents} />;
}
