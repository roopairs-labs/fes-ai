"use client";

import { IconCheck } from "@tabler/icons-react";

import type { ComposerModel } from "@/lib/models";
import { ModelGlyph } from "../model-glyph";
import { KeyMark } from "./own-marks";

export const ROW =
  "flex w-full cursor-pointer items-center gap-2 rounded-lg px-2 py-1 text-left text-[13.5px]/5 transition-colors duration-100 hover:bg-accent hover:text-accent-foreground";

/** One model in the compact picker. */
export function ModelRow({
  model,
  selected,
  onSelect,
}: {
  model: ComposerModel;
  selected: boolean;
  onSelect: () => void;
}) {
  return (
    <button type="button" className={ROW} onClick={onSelect}>
      <ModelGlyph model={model} size={15} className="shrink-0 text-muted-foreground" />
      <span className="min-w-0 truncate">{model.name}</span>
      {model.own?.kind === "key" && <KeyMark />}
      {selected && <IconCheck size={14} className="ml-auto shrink-0 text-muted-foreground" />}
    </button>
  );
}
