"use client";

import { useState } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import type { CustomSkill } from "@/lib/custom-skills";
import { errorText } from "@/lib/integrations-data";
import { showToast } from "@/lib/toasts";

/* Write or edit one custom skill. `skill` undefined => add mode. The
   instructions are the skill — the model pulls them in whenever the name or
   description sounds relevant to the conversation. */

const MAX_NAME_LENGTH = 60;
const MAX_DESCRIPTION_LENGTH = 240;
const MAX_INSTRUCTIONS_LENGTH = 100_000;

function FieldLabel({ children }: { children: React.ReactNode }) {
  return (
    <span className="text-xs font-medium text-muted-foreground">
      {children}
    </span>
  );
}

export function CustomSkillForm({
  skill,
  onSave,
  onCancel,
}: {
  skill?: CustomSkill;
  onSave: (args: {
    name: string;
    description?: string;
    instructions: string;
  }) => Promise<void>;
  onCancel: () => void;
}) {
  const [name, setName] = useState(skill?.name ?? "");
  const [description, setDescription] = useState(skill?.description ?? "");
  const [instructions, setInstructions] = useState(skill?.instructions ?? "");
  const [saving, setSaving] = useState(false);

  const trimmedName = name.trim();
  const trimmedInstructions = instructions.trim();
  const canSubmit = trimmedName.length > 0 && trimmedInstructions.length > 0;
  const changed =
    name !== (skill?.name ?? "") ||
    description !== (skill?.description ?? "") ||
    instructions !== (skill?.instructions ?? "");

  const handleSave = async () => {
    if (!canSubmit || saving) return;
    setSaving(true);
    try {
      await onSave({
        name: trimmedName,
        description: description.trim() || undefined,
        instructions: trimmedInstructions,
      });
      onCancel();
    } catch (error) {
      showToast(errorText(error, "Couldn't save that skill. Try again."));
      setSaving(false);
    }
  };

  return (
    <div className="flex flex-col gap-3" data-unsaved={changed || undefined}>
      <label className="flex flex-col gap-1.5">
        <FieldLabel>Name</FieldLabel>
        <Input
          value={name}
          onChange={(event) => setName(event.target.value)}
          placeholder="Weekly report format"
          maxLength={MAX_NAME_LENGTH}
        />
      </label>

      <label className="flex flex-col gap-1.5">
        <FieldLabel>Description</FieldLabel>
        <Input
          value={description}
          onChange={(event) => setDescription(event.target.value)}
          placeholder="Optional. When should chats use it?"
          maxLength={MAX_DESCRIPTION_LENGTH}
        />
        <p className="text-[11.5px] text-muted-foreground/70">
          Every chat sees the name and description, and reads the instructions
          when they fit the question.
        </p>
      </label>

      <label className="flex flex-col gap-1.5">
        <FieldLabel>Instructions</FieldLabel>
        <textarea
          value={instructions}
          onChange={(event) =>
            setInstructions(
              event.target.value.slice(0, MAX_INSTRUCTIONS_LENGTH),
            )
          }
          rows={6}
          maxLength={MAX_INSTRUCTIONS_LENGTH}
          placeholder="e.g. When I ask for a weekly report, structure it as: wins, blockers, next week. Keep it under 300 words."
          className="w-full resize-y rounded-lg bg-well px-3 py-2.5 text-[13px]/5 shadow-[inset_0_0_0_1px_var(--well-outline),inset_0_1px_0_0_var(--well-highlight)] outline-none transition-shadow placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring"
        />
      </label>

      <div className="mt-1 flex items-center justify-end gap-2">
        <Button variant="ghost" size="sm" disabled={saving} onClick={onCancel}>
          Cancel
        </Button>
        <Button
          size="sm"
          disabled={!canSubmit || saving}
          className="min-w-[84px]"
          onClick={() => void handleSave()}
        >
          {saving ? <Spinner /> : skill ? "Save" : "Add skill"}
        </Button>
      </div>
    </div>
  );
}
