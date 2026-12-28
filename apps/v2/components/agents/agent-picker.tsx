"use client";

import { IconCheck, IconRobotFace, IconSettings } from "@tabler/icons-react";

import { SectionErrorBoundary } from "@/components/errors/section-error-boundary";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useAgents, type Agent } from "@/lib/agents";
import { useView } from "@/lib/view";
import { useTurnedOff } from "@/lib/workspace-modules";

/* The composer's agent chip. Empty, it is a quiet icon; with an agent picked
   it wears the agent's name, so you always know who is answering. On home
   the pick applies to the next new chat; in a chat it switches that chat.
   Not there when a workspace admin turned Agents off for this person. When
   the agents can't load it says so in its own place, and the chat stays. */

function Row({
  label,
  description,
  active,
  onSelect,
}: {
  label: string;
  description?: string;
  active: boolean;
  onSelect: () => void;
}) {
  return (
    <DropdownMenuItem onClick={onSelect} className="items-start py-1.5">
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate font-medium">{label}</span>
        {description && (
          <span className="line-clamp-1 text-[12px]/4 text-muted-foreground">
            {description}
          </span>
        )}
      </span>
      <IconCheck
        size={14}
        className={`mt-0.5 ${active ? "opacity-100" : "opacity-0"}`}
      />
    </DropdownMenuItem>
  );
}

type PickerProps = {
  value: string | null;
  onChange: (key: string | null) => void;
};

export function AgentPicker(props: PickerProps) {
  if (useTurnedOff("agents")) return null;
  return (
    <SectionErrorBoundary label="Agents" variant="compact">
      <AgentMenu {...props} />
    </SectionErrorBoundary>
  );
}

function AgentMenu({ value, onChange }: PickerProps) {
  const { starters, mine } = useAgents();
  const { openAgents } = useView();
  const all: Agent[] = [...(starters ?? []), ...(mine ?? [])];
  const current = value ? all.find((agent) => agent.key === value) : undefined;

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label={current ? `Agent: ${current.name}. Change agent` : "Choose an agent"}
        className={`flex h-9 min-w-9 cursor-pointer items-center gap-1.5 rounded-full text-[13.5px]/4 font-medium transition-colors duration-150 hover:bg-black/[0.05] hover:text-foreground data-popup-open:bg-black/[0.05] data-popup-open:text-foreground dark:hover:bg-white/[0.06] dark:data-popup-open:bg-white/[0.06] ${
          current ? "px-3 text-foreground" : "w-9 justify-center text-muted-foreground"
        }`}
      >
        <IconRobotFace size={16} stroke={1.9} className="shrink-0" />
        {current && <span className="max-w-[9rem] truncate">{current.name}</span>}
      </DropdownMenuTrigger>
      <DropdownMenuContent side="top" align="end" sideOffset={6} className="w-72 p-1">
        <Row
          label="No agent"
          description="The regular FES AI assistant"
          active={!current}
          onSelect={() => onChange(null)}
        />
        <DropdownMenuSeparator />
        <DropdownMenuGroup>
          <DropdownMenuLabel>Starter agents</DropdownMenuLabel>
          {(starters ?? []).map((agent) => (
            <Row
              key={agent.key}
              label={agent.name}
              description={agent.description}
              active={agent.key === value}
              onSelect={() => onChange(agent.key)}
            />
          ))}
        </DropdownMenuGroup>
        {(mine ?? []).length > 0 && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuGroup>
              <DropdownMenuLabel>Your agents</DropdownMenuLabel>
              {(mine ?? []).map((agent) => (
                <Row
                  key={agent.key}
                  label={agent.name}
                  description={agent.description}
                  active={agent.key === value}
                  onSelect={() => onChange(agent.key)}
                />
              ))}
            </DropdownMenuGroup>
          </>
        )}
        <DropdownMenuSeparator />
        <DropdownMenuItem onClick={openAgents}>
          <IconSettings size={15} />
          Manage agents
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
