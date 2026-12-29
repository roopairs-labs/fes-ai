import { planName } from "@whirl/backend/convex/aiPlans/providers";
import { IconCoinFilled, IconGiftFilled, IconKeyFilled } from "@tabler/icons-react";

import type { Payer } from "@/lib/model-payer";
import type { ComposerModel } from "@/lib/models";

/* How the model menu says who pays. */

const MARKS = {
  key: { icon: IconKeyFilled, words: "Your key" },
  credits: { icon: IconCoinFilled, words: "Credits" },
  free: { icon: IconGiftFilled, words: "Free" },
} as const;

export function PayerMark({ payer }: { payer: Payer }) {
  const { icon: Mark, words } = MARKS[payer];
  return (
    <span className="flex h-4 shrink-0 items-center gap-1 rounded-full bg-black/[0.05] px-1.5 text-[11px]/4 font-medium whitespace-nowrap text-muted-foreground dark:bg-white/[0.06]">
      <Mark size={9} aria-hidden />
      {words}
    </span>
  );
}

/** Whose plan the chip's model is on. A phone keeps just the name. */
export function PlanTag({ model }: { model: ComposerModel }) {
  if (model.own?.kind !== "plan") return null;
  return (
    <span className="font-normal">
      · {planName(model.own.provider)}
      <span className="max-sm:hidden"> plan</span>
    </span>
  );
}
