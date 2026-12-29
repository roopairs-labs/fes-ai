"use client";

import {
  IconBrain,
  IconCheck,
  IconEyeFilled,
  IconFileFilled,
  IconLockFilled,
  IconPhotoFilled,
  IconStar,
  IconStarFilled,
} from "@tabler/icons-react";

import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import type { Payer } from "@/lib/model-payer";
import type { ComposerModel } from "@/lib/models";
import { FesLogo } from "../fes-logo";
import { ModelGlyph } from "../model-glyph";
import { PayerMark } from "./payer-mark";

function CapabilityIcon({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <Tooltip>
      <TooltipTrigger render={<span className="flex cursor-default items-center" />}>
        {children}
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}

/* The whirl-mark badge on white-labeled tiers: no words, just the rings —
   hover for the point. */
function MoreUsageBadge() {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <span className="flex size-5 shrink-0 cursor-default items-center justify-center rounded-full bg-black/[0.06] text-[#595959] dark:bg-white/[0.09] dark:text-[#d4d4d4]" />
        }
      >
        <span className="relative block size-3">
          <FesLogo size={12} />
        </span>
      </TooltipTrigger>
      <TooltipContent>You get extra usage on this model.</TooltipContent>
    </Tooltip>
  );
}

/* The capability strip under a model's name: one pill of tiny marks
   (vision, files, thinking, image output), plus the whirl badge on our
   white-labeled tiers. A model old enough to earn no marks gets no pill —
   an empty one reads as a rendering glitch. */
function ModelTags({ model }: { model: ComposerModel }) {
  const thinks = model.thinkingLevels.some((level) => level !== "none");
  const hasMarks = model.vision || model.files || thinks || model.imageOutput;
  if (!hasMarks && !model.whiteLabel) return null;
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {hasMarks && (
        <span className="flex h-5 items-center gap-1.5 rounded-full bg-black/[0.05] px-2 text-muted-foreground dark:bg-white/[0.06]">
          {model.vision && (
            <CapabilityIcon label="Sees images">
              <IconEyeFilled size={12} />
            </CapabilityIcon>
          )}
          {model.files && (
            <CapabilityIcon label="Reads files">
              <IconFileFilled size={12} />
            </CapabilityIcon>
          )}
          {thinks && (
            <CapabilityIcon label="Can think">
              <IconBrain size={12} stroke={2.5} />
            </CapabilityIcon>
          )}
          {model.imageOutput && (
            <CapabilityIcon label="Makes images">
              <IconPhotoFilled size={12} />
            </CapabilityIcon>
          )}
        </span>
      )}
      {model.whiteLabel && <MoreUsageBadge />}
    </div>
  );
}

/* One catalog list row: the model button (a locked row still shows off the
   model — the click just leads to billing instead of selecting) plus the
   favorite star. Shared by the main list and the legacy shelf. It says who
   pays where that can be told. */
export function CatalogRow({
  model,
  selected,
  isLocked,
  favorite,
  payer,
  onSelect,
  onUpgrade,
  onToggleFavorite,
}: {
  model: ComposerModel;
  selected: boolean;
  isLocked: boolean;
  favorite: boolean;
  payer?: Payer | null;
  onSelect: () => void;
  onUpgrade: () => void;
  onToggleFavorite: () => void;
}) {
  return (
    <div className="group/model relative">
      <button
        type="button"
        onClick={() => (isLocked ? onUpgrade() : onSelect())}
        className={`flex w-full cursor-pointer flex-col gap-1 rounded-lg px-2 py-1.5 text-left transition-colors duration-100 hover:bg-accent ${
          isLocked ? "pr-20" : "pr-10"
        }`}
      >
        <span
          className={`flex items-center gap-2 text-[13.5px]/5 font-medium ${
            isLocked ? "text-muted-foreground" : ""
          }`}
        >
          <ModelGlyph
            model={model}
            size={15}
            className="shrink-0 text-muted-foreground"
          />
          <span className="truncate">{model.fullName ?? model.name}</span>
          {payer && <PayerMark payer={payer} />}
          {isLocked && (
            <IconLockFilled
              size={13}
              className="shrink-0 text-muted-foreground"
            />
          )}
          {selected && (
            <IconCheck size={14} className="shrink-0 text-muted-foreground" />
          )}
        </span>
        <ModelTags model={model} />
      </button>
      {isLocked ? (
        <button
          type="button"
          onClick={onUpgrade}
          className="absolute top-2 right-1.5 flex h-5 cursor-pointer items-center rounded-full bg-black/[0.05] px-2 text-[11px] font-medium text-foreground transition-[background-color,scale] duration-150 hover:bg-black/[0.09] active:scale-95 dark:bg-white/[0.06] dark:hover:bg-white/[0.1]"
        >
          Upgrade
        </button>
      ) : (
        <button
          type="button"
          aria-label={
            favorite
              ? `Unpin ${model.name} from the model menu`
              : `Pin ${model.name} to the model menu`
          }
          aria-pressed={favorite}
          onClick={onToggleFavorite}
          className="absolute top-1.5 right-1.5 flex size-6 cursor-pointer items-center justify-center rounded-lg text-muted-foreground transition-[background-color,color,scale] duration-150 hover:bg-black/[0.05] hover:text-foreground active:scale-90 dark:hover:bg-white/[0.06]"
        >
          {favorite ? <IconStarFilled size={14} /> : <IconStar size={14} />}
        </button>
      )}
    </div>
  );
}
