"use client";

import {
  IconCopy,
  IconEye,
  IconHandStop,
  IconMessagePlus,
  IconPencil,
  IconTrash,
} from "@tabler/icons-react";

import { Button } from "@/components/ui/button";
import {
  agentCapabilityLabels,
  permissionLabel,
  type Agent,
} from "@/lib/agents";
import { AgentGlyph } from "./agent-glyph";

/* One agent on the Agents page: what it is, what it can reach, whether it
   may act, and what you can do with it. Starters can be copied; your own
   agents can be edited and deleted. */

export function PermissionPill({ mode }: { mode: Agent["permissions"]["mode"] }) {
  const Icon = mode === "read_only" ? IconEye : IconHandStop;
  return (
    <span className="inline-flex items-center gap-1 rounded-full bg-muted px-2 py-0.5 text-[11.5px]/4 font-medium text-muted-foreground">
      <Icon size={12} stroke={2} />
      {permissionLabel(mode)}
    </span>
  );
}

export function AgentCard({
  agent,
  searchOn,
  onStart,
  onCopy,
  onEdit,
  onDelete,
}: {
  agent: Agent;
  /** Whether this deployment can search the web (lib/deployment-features). */
  searchOn: boolean;
  onStart: () => void;
  onCopy?: () => void;
  onEdit?: () => void;
  onDelete?: () => void;
}) {
  const capabilities = agentCapabilityLabels(agent, searchOn);
  return (
    <article className="flex flex-col gap-3 rounded-xl border border-border bg-surface p-4">
      <div className="flex items-start gap-3">
        <AgentGlyph />
        <div className="min-w-0 flex-1">
          <h3 className="truncate text-[14.5px] font-semibold tracking-tight">
            {agent.name}
          </h3>
          {agent.description && (
            <p className="mt-0.5 line-clamp-2 text-[13px]/5 text-muted-foreground">
              {agent.description}
            </p>
          )}
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        <PermissionPill mode={agent.permissions.mode} />
        {capabilities.map((label) => (
          <span
            key={label}
            className="rounded-full bg-well px-2 py-0.5 text-[11.5px]/4 text-muted-foreground shadow-[inset_0_0_0_1px_var(--well-outline)]"
          >
            {label}
          </span>
        ))}
      </div>
      <div className="mt-auto flex items-center gap-1.5 pt-1">
        <Button size="sm" onClick={onStart}>
          <IconMessagePlus data-icon="inline-start" />
          Start a chat
        </Button>
        {onCopy && (
          <Button size="sm" variant="ghost" onClick={onCopy}>
            <IconCopy data-icon="inline-start" />
            Copy and edit
          </Button>
        )}
        {onEdit && (
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label={`Edit ${agent.name}`}
            onClick={onEdit}
          >
            <IconPencil size={15} />
          </Button>
        )}
        {onDelete && (
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label={`Delete ${agent.name}`}
            onClick={onDelete}
          >
            <IconTrash size={15} />
          </Button>
        )}
      </div>
    </article>
  );
}
