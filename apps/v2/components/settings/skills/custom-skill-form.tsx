"use client";

import { useRef, useState } from "react";

import { Field } from "@/components/orders/form-bits";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import type { CustomSkill } from "@/lib/custom-skills";
import { errorText } from "@/lib/integrations-data";
import { showToast } from "@/lib/toasts";

/* Write or edit one custom skill. `skill` undefined => add mode. The
   instructions are the skill — the model pulls them in whenever the name or
   description sounds relevant to the conversation.
 *
 * It takes the place of the button that opened it, so the cursor starts in the
 * name. Saving stays possible with something missing, and says what. */

const MAX_NAME_LENGTH = 60;
const MAX_DESCRIPTION_LENGTH = 240;
const MAX_INSTRUCTIONS_LENGTH = 100_000;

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
  const [tried, setTried] = useState(false);
  const nameBox = useRef<HTMLInputElement>(null);
  const instructionsBox = useRef<HTMLTextAreaElement>(null);

  const trimmedName = name.trim();
  const trimmedInstructions = instructions.trim();
  const noName = tried && !trimmedName;
  const noInstructions = tried && !trimmedInstructions;
  const changed =
    name !== (skill?.name ?? "") ||
    description !== (skill?.description ?? "") ||
    instructions !== (skill?.instructions ?? "");

  const handleSave = async () => {
    if (saving) return;
    if (!trimmedName || !trimmedInstructions) {
      setTried(true);
      (trimmedName ? instructionsBox : nameBox).current?.focus();
      return;
    }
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
      <Field label="Name" error={noName ? "Give the skill a name." : undefined}>
        <Input
          ref={nameBox}
          autoFocus
          value={name}
          onChange={(event) => setName(event.target.value)}
          placeholder="Weekly report format"
          maxLength={MAX_NAME_LENGTH}
          aria-invalid={noName || undefined}
        />
      </Field>

      <Field label="Description">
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
      </Field>

      <Field
        label="Instructions"
        error={noInstructions ? "Write what chats should do." : undefined}
      >
        <textarea
          ref={instructionsBox}
          value={instructions}
          onChange={(event) =>
            setInstructions(
              event.target.value.slice(0, MAX_INSTRUCTIONS_LENGTH),
            )
          }
          rows={6}
          maxLength={MAX_INSTRUCTIONS_LENGTH}
          aria-invalid={noInstructions || undefined}
          placeholder="e.g. When I ask for a weekly report, structure it as: wins, blockers, next week. Keep it under 300 words."
          className="w-full resize-y rounded-lg bg-well px-3 py-2.5 text-[13px]/5 shadow-[inset_0_0_0_1px_var(--well-outline),inset_0_1px_0_0_var(--well-highlight)] outline-none transition-shadow placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring"
        />
      </Field>

      <div className="mt-1 flex items-center justify-end gap-2">
        <Button variant="ghost" size="sm" disabled={saving} onClick={onCancel}>
          Cancel
        </Button>
        <Button
          size="sm"
          disabled={saving}
          className="min-w-[84px]"
          onClick={() => void handleSave()}
        >
          {saving ? <Spinner /> : skill ? "Save" : "Add skill"}
        </Button>
      </div>
    </div>
  );
}
