"use client";

import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { IconKeyFilled } from "@tabler/icons-react";
import type { ModelKeyView } from "@whirl/backend/convex/modelKeys/manage";

import { Button } from "@/components/ui/button";
import { KEY_TROUBLE } from "@/lib/key-trouble";
import { EASE_OUT } from "@/lib/motion";
import { SettingsCard, SettingsRow } from "./settings-rows";

const REASON: Record<ModelKeyView["status"] | "missing" | "paused" | "workspace_off", string> = {
  missing:
    "Every reply uses it until you add your own OpenRouter key. After that, chat offers the models you turn on below.",
  invalid: `${KEY_TROUBLE.invalid}, so every reply uses the free model until you fix it.`,
  unverified: `${KEY_TROUBLE.unverified}, so every reply uses the free model for now.`,
  valid: "",
  paused: `${KEY_TROUBLE.paused}, so every reply uses the free model until you resume it.`,
  workspace_off: `${KEY_TROUBLE.workspace_off}, so every reply uses the free model.`,
};

const FOLDED = { height: 0, opacity: 0 };

/* Without a working key of your own, chat has one model whatever the list
   below says (convex/freeTier). This says so, and leads to the key. It folds
   in and out because the answer arrives after the page does, and goes away
   the moment a key works. */
export function FreeModelNote({
  show,
  status,
  hold,
  onGoToKey,
}: {
  show: boolean;
  /** The saved key's status, or undefined when there is no key. */
  status: ModelKeyView["status"] | undefined;
  /** What has the saved key turned off, if anything has. */
  hold?: "paused" | "workspace_off";
  onGoToKey: () => void;
}) {
  const reduceMotion = useReducedMotion();
  return (
    <AnimatePresence initial={false}>
      {show && (
        <motion.div
          initial={FOLDED}
          animate={{ height: "auto", opacity: 1 }}
          exit={FOLDED}
          transition={{ duration: reduceMotion ? 0 : 0.2, ease: EASE_OUT }}
          className="overflow-hidden"
        >
          <SettingsCard className="mb-4">
            <SettingsRow
              icon={IconKeyFilled}
              title="You're on the free model"
              description={REASON[hold ?? status ?? "missing"]}
            >
              {/* Nothing of theirs to go to where the workspace says no. */}
              {hold !== "workspace_off" && (
                <Button variant="secondary" onClick={onGoToKey}>
                  {status ? "Check your key" : "Add your key"}
                </Button>
              )}
            </SettingsRow>
          </SettingsCard>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
