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
import { DialogStickyFooter } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { offeredGrants, sameAgent, type AgentInput } from "@/lib/agents";
import { useCustomSkills } from "@/lib/custom-skills";
import { useDeploymentFeatures } from "@/lib/deployment-features";
import { errorText } from "@/lib/integrations-data";
import { useMcpServers } from "@/lib/mcp-servers";
import { useInstalledSkills } from "@/lib/skills-data";
import { showToast } from "@/lib/toasts";
import { useTurnedOff } from "@/lib/workspace-modules";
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

function toggle(list: readonly string[], value: string): string[] {
  return list.includes(value)
    ? list.filter((item) => item !== value)
    : [...list, value];
}

/** Something the user has, and whether a chat can use it right now. */
type Owned = { name: string; enabled: boolean };

/** Names the form offers: what the user has now, plus anything the recipe
 *  already names that is no longer there, so editing never drops it silently.
 *  What a chat can't use says so, because the agent doesn't get it either.
 *  Until `owned` arrives nothing can be called gone, so saved names stand as they are. */
function choices(
  owned: readonly Owned[] | undefined,
  saved: readonly string[],
  hints: { paused: string; gone: string; goneHint: string },
): ToggleChipOption[] {
  if (!owned) return saved.map((name) => ({ value: name, label: name }));
  /* A chat goes by the name alone, so one that is on speaks for its namesakes. */
  const byName = new Map<string, Owned>();
  for (const one of owned) {
    const key = one.name.trim().toLowerCase();
    if (!byName.get(key)?.enabled) byName.set(key, one);
  }
  /* The recipe's own spelling is the chip's value, so a name it already has
     shows as picked and can be taken off, whatever its letters are now. */
  const spelled = new Map(saved.map((name) => [name.trim().toLowerCase(), name]));
  return [
    ...[...byName].map(([key, { name, enabled }]) => {
      const value = spelled.get(key) ?? name;
      return enabled ? { value, label: name } : { value, label: `${name} (paused)`, hint: hints.paused };
    }),
    ...saved
      .filter((name) => !byName.has(name.trim().toLowerCase()))
      .map((name) => ({ value: name, label: `${name} (${hints.gone})`, hint: hints.goneHint })),
  ];
}

const INTEGRATION_CHOICES = {
  paused: "Resume it in Integrations for this agent to use it.",
  gone: "not connected",
  goneHint: "Connect it again for this agent to use it.",
};
const SKILL_CHOICES = {
  paused: "Resume it in Settings > Skills for this agent to use it.",
  gone: "not available",
  goneHint: "It was deleted, or isn't available right now. This agent works without it.",
};

export function AgentForm({
  initial,
  submitLabel,
  onSave,
  onCancel,
}: {
  initial: AgentInput;
  submitLabel: string;
  onSave: (input: AgentInput) => Promise<void>;
  onCancel: () => void;
}) {
  const [draft, setDraft] = useState<AgentInput>(initial);
  const [saving, setSaving] = useState(false);
  const { servers } = useMcpServers();
  const installedSkills = useInstalledSkills();
  const { skills: customSkills } = useCustomSkills();
  const { search: searchOn } = useDeploymentFeatures();
  const integrationsOff = useTurnedOff("integrations");

  const integrationOptions = useMemo(
    () => choices(servers, draft.tools.integrations, INTEGRATION_CHOICES),
    [servers, draft.tools.integrations],
  );
  const ownedSkills = useMemo(
    () =>
      installedSkills && customSkills
        ? [...installedSkills.filter((skill) => skill.available !== false), ...customSkills]
        : undefined,
    [installedSkills, customSkills],
  );
  const skillOptions = useMemo(
    () => choices(ownedSkills, draft.skills, SKILL_CHOICES),
    [ownedSkills, draft.skills],
  );

  const canSubmit =
    draft.name.trim().length > 0 && draft.instructions.trim().length > 0;

  const save = async () => {
    if (!canSubmit || saving) return;
    setSaving(true);
    try {
      await onSave({
        ...draft,
        name: draft.name.trim(),
        description: draft.description?.trim() || undefined,
        instructions: draft.instructions.trim(),
      });
      onCancel();
    } catch (error) {
      showToast(errorText(error, "Couldn't save that agent. Try again."));
      setSaving(false);
    }
  };

  return (
    <div className="flex flex-col gap-4" data-unsaved={!sameAgent(draft, initial) || undefined}>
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
          /* No limit here: it would drop the end of a long paste without a word.
             Saving says what the limit is. */
          onChange={(event) => setDraft({ ...draft, instructions: event.target.value })}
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

      {/* Saving still keeps the ones the agent has, for when it's on again. */}
      {!integrationsOff && (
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
              options={integrationOptions}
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
      )}

      <div className="flex flex-col gap-1.5">
        <FieldLabel hint="Picked skills load at the start of every chat.">
          Skills
        </FieldLabel>
        {skillOptions.length > 0 ? (
          <ToggleChips
            aria-label="Skills"
            options={skillOptions}
            selected={draft.skills}
            onToggle={(value) =>
              setDraft({ ...draft, skills: toggle(draft.skills, value) })
            }
          />
        ) : !ownedSkills ? (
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

      <DialogStickyFooter>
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
      </DialogStickyFooter>
    </div>
  );
}
