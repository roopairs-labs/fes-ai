"use client";

import { useMemo, useState } from "react";
import { IconEye, IconHandStop } from "@tabler/icons-react";

import {
  AGENT_LIMITS,
  BUILTIN_TOOL_GRANTS,
  builtinToolLabel,
  PERMISSION_LABELS,
  type AgentPermissionMode,
} from "@whirl/backend/convex/agentKit/spec";
import { ChoiceCapsules } from "@/components/settings/choice-capsules";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { offeredGrants, type AgentInput } from "@/lib/agents";
import { useCustomSkills } from "@/lib/custom-skills";
import { useDeploymentFeatures } from "@/lib/deployment-features";
import { errorText } from "@/lib/integrations-data";
import { useMcpServers, type McpServer } from "@/lib/mcp-servers";
import { useInstalledSkills } from "@/lib/skills-data";
import { ToggleChips, type ToggleChipOption } from "./toggle-chips";

/* Create or edit one agent. Everything here is plain data (the recipe in
   convex/agentKit/spec.ts): what it is for, how it behaves, what it may
   reach, and whether it may act. The server checks it all again on save. */

export const EMPTY_AGENT: AgentInput = {
  name: "",
  description: "",
  instructions: "",
  tools: { builtin: ["fes_directory", "manufacturer_locator"], integrations: [] },
  skills: [],
  permissions: { mode: "read_only" },
  trigger: { kind: "chat" },
};

/* Every integration call needs an approval today, and a read-only agent never
   asks for one (convex/agentKit/policy.ts). */
const INTEGRATION_HINTS: Record<AgentPermissionMode, string> = {
  read_only: `Read-only agents can't use integrations. Choose "Asks before actions" below.`,
  ask_before_actions: "The agent asks you in the chat each time before it uses one of these.",
};

function FieldLabel({
  children,
  hint,
}: {
  children: React.ReactNode;
  hint?: string;
}) {
  return (
    <span className="flex flex-col gap-0.5">
      <span className="text-xs font-medium text-muted-foreground">{children}</span>
      {hint && (
        <span className="text-[11.5px] text-muted-foreground/70">{hint}</span>
      )}
    </span>
  );
}

/** Names match whatever their case, the way the server matches them. */
function toggle(list: readonly string[], value: string): string[] {
  const others = list.filter((item) => item.toLowerCase() !== value.toLowerCase());
  return others.length < list.length ? others : [...list, value];
}

/** Names the form offers: what the user has now, plus anything the recipe
 *  already names that is no longer installed, so editing never drops it
 *  silently. */
function withSaved(
  available: string[],
  saved: readonly string[],
): ToggleChipOption[] {
  /* Agents pick by name, so two things with one name are one choice. */
  const seen = new Map(available.map((name) => [name.toLowerCase(), name]));
  return [
    ...[...seen.values()].map((name) => ({ value: name, label: name })),
    ...saved
      .filter((name) => !seen.has(name.toLowerCase()))
      .map((name) => ({
        value: name,
        label: `${name} (not connected)`,
        hint: "Connect it again for this agent to use it.",
      })),
  ];
}

/** Say it on the chip when the user has something the agent can't use now. */
function withStatus(
  options: ToggleChipOption[],
  owned: readonly { name: string; status: string | null }[] | undefined,
): ToggleChipOption[] {
  return options.map((option) => {
    const same = (owned ?? []).filter(
      (item) => item.name.toLowerCase() === option.value.toLowerCase(),
    );
    const status = same.every((item) => item.status) ? same[0]?.status : null;
    return status ? { ...option, label: `${option.label} (${status})` } : option;
  });
}

const pausedStatus = ({ enabled }: { enabled: boolean }) => (enabled ? null : "paused");

function serverStatus(server: McpServer): string | null {
  if (server.needsReauth) return "needs reconnecting";
  if (server.authMode === "oauth" && !server.oauthConnected) return "not connected yet";
  return pausedStatus(server);
}

export function AgentForm({
  initial,
  submitLabel,
  onSave,
  onCancel,
  onChanged,
}: {
  initial: AgentInput;
  submitLabel: string;
  onSave: (input: AgentInput) => Promise<void>;
  onCancel: () => void;
  /** Called on every edit, so the page knows closing would lose something. */
  onChanged: () => void;
}) {
  const [draft, storeDraft] = useState<AgentInput>(initial);
  const setDraft = (next: AgentInput) => {
    storeDraft(next);
    onChanged();
  };
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const { servers } = useMcpServers();
  const installedSkills = useInstalledSkills();
  const { skills: customSkills } = useCustomSkills();
  const { search: searchOn } = useDeploymentFeatures();

  /* Until a list arrives, the names the agent already has stand as they are:
     nothing can be called missing yet. */
  const integrationOptions = useMemo(
    () =>
      withSaved(
        servers?.map((server) => server.name) ?? draft.tools.integrations,
        draft.tools.integrations,
      ),
    [servers, draft.tools.integrations],
  );
  const skillOptions = useMemo(
    () =>
      withSaved(
        installedSkills && customSkills
          ? [...installedSkills, ...customSkills].map((skill) => skill.name)
          : draft.skills,
        draft.skills,
      ),
    [installedSkills, customSkills, draft.skills],
  );

  const canSubmit =
    draft.name.trim().length > 0 && draft.instructions.trim().length > 0;

  const save = async () => {
    if (!canSubmit || saving) return;
    setSaving(true);
    setProblem(null);
    try {
      await onSave({
        ...draft,
        name: draft.name.trim(),
        description: draft.description?.trim() || undefined,
        instructions: draft.instructions.trim(),
      });
      onCancel();
    } catch (error) {
      setProblem(errorText(error, "Couldn't save that agent. Try again."));
      setSaving(false);
    }
  };

  return (
    <div className="flex flex-col gap-4">
      <label className="flex flex-col gap-1.5">
        <FieldLabel>Name</FieldLabel>
        <Input
          value={draft.name}
          onChange={(event) => setDraft({ ...draft, name: event.target.value })}
          placeholder="Walk-in Cooler Helper"
          maxLength={AGENT_LIMITS.name}
        />
      </label>

      <label className="flex flex-col gap-1.5">
        <FieldLabel>Description</FieldLabel>
        <Input
          value={draft.description ?? ""}
          onChange={(event) =>
            setDraft({ ...draft, description: event.target.value })
          }
          placeholder="Optional. What is this agent for?"
          maxLength={AGENT_LIMITS.description}
        />
      </label>

      <label className="flex flex-col gap-1.5">
        <FieldLabel hint="The agent follows these in every chat it runs.">
          Goal and instructions
        </FieldLabel>
        <textarea
          value={draft.instructions}
          onChange={(event) =>
            setDraft({ ...draft, instructions: event.target.value })
          }
          rows={6}
          placeholder="e.g. Help our kitchen managers with walk-in cooler problems. Start with safe checks, then find a Service Company near the store."
          className="w-full resize-y rounded-lg bg-well px-3 py-2.5 text-[13px]/5 shadow-[inset_0_0_0_1px_var(--well-outline),inset_0_1px_0_0_var(--well-highlight)] outline-none transition-shadow placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring"
        />
      </label>

      <div className="flex flex-col gap-1.5">
        <FieldLabel hint="Calculators, clarifying questions and equipment playbooks are always on.">
          What it can use
        </FieldLabel>
        <ToggleChips
          aria-label="Built-in capabilities"
          options={offeredGrants(BUILTIN_TOOL_GRANTS, searchOn).map((grant) => ({
            value: grant,
            label: builtinToolLabel(grant, draft.permissions.mode).label,
            hint: builtinToolLabel(grant, draft.permissions.mode).description,
          }))}
          selected={draft.tools.builtin}
          onToggle={(value) =>
            setDraft({
              ...draft,
              tools: {
                ...draft.tools,
                builtin: toggle(
                  draft.tools.builtin,
                  value,
                ) as AgentInput["tools"]["builtin"],
              },
            })
          }
        />
      </div>

      <div className="flex flex-col gap-1.5">
        <FieldLabel
          hint={
            integrationOptions.length > 0
              ? INTEGRATION_HINTS[draft.permissions.mode]
              : undefined
          }
        >
          Connected integrations
        </FieldLabel>
        {integrationOptions.length > 0 ? (
          <ToggleChips
            aria-label="Integrations"
            options={withStatus(
              integrationOptions,
              servers?.map((server) => ({ name: server.name, status: serverStatus(server) })),
            )}
            selected={draft.tools.integrations}
            onToggle={(value) =>
              setDraft({
                ...draft,
                tools: {
                  ...draft.tools,
                  integrations: toggle(draft.tools.integrations, value),
                },
              })
            }
          />
        ) : !servers ? (
          <Skeleton className="h-8 w-28 rounded-full" />
        ) : (
          <p className="text-[12.5px] text-muted-foreground">
            No integrations connected yet. Add one from Integrations to let an
            agent use it.
          </p>
        )}
      </div>

      <div className="flex flex-col gap-1.5">
        <FieldLabel hint="Picked skills load at the start of every chat.">
          Skills
        </FieldLabel>
        {skillOptions.length > 0 ? (
          <ToggleChips
            aria-label="Skills"
            options={withStatus(
              skillOptions,
              [...(installedSkills ?? []), ...(customSkills ?? [])].map((skill) => ({
                name: skill.name,
                status: pausedStatus(skill),
              })),
            )}
            selected={draft.skills}
            onToggle={(value) =>
              setDraft({ ...draft, skills: toggle(draft.skills, value) })
            }
          />
        ) : !installedSkills || !customSkills ? (
          <Skeleton className="h-8 w-28 rounded-full" />
        ) : (
          <p className="text-[12.5px] text-muted-foreground">
            No skills installed yet.
          </p>
        )}
      </div>

      <div className="flex flex-col gap-1.5">
        <FieldLabel hint={PERMISSION_LABELS[draft.permissions.mode].description}>
          Permissions
        </FieldLabel>
        <ChoiceCapsules<AgentPermissionMode>
          aria-label="Permissions"
          value={draft.permissions.mode}
          onChange={(mode) => setDraft({ ...draft, permissions: { mode } })}
          options={[
            { value: "read_only", label: "Read-only", icon: IconEye },
            {
              value: "ask_before_actions",
              label: "Asks before actions",
              icon: IconHandStop,
            },
          ]}
        />
      </div>

      {problem && (
        <p role="alert" className="text-[12.5px] text-destructive">
          {problem}
        </p>
      )}

      <div className="mt-1 flex items-center justify-end gap-2">
        <Button variant="ghost" size="sm" disabled={saving} onClick={onCancel}>
          Cancel
        </Button>
        <Button
          size="sm"
          disabled={!canSubmit || saving}
          className="min-w-[96px]"
          onClick={() => void save()}
        >
          {saving ? <Spinner /> : submitLabel}
        </Button>
      </div>
    </div>
  );
}
