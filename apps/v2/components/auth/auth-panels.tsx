"use client";

import { AnimatePresence, motion } from "motion/react";

import { stepMotion } from "./bits";
import { SignInPanel } from "./sign-in-panel";
import { SignUpPanel } from "./sign-up-panel";

export type AuthMode = "sign-in" | "sign-up";

/* The two forms and the swap between them, for the dialog and the invite
   page to put on their own surface. */
export function AuthPanels({
  mode,
  onModeChange,
  onDone,
  invitedEmail,
  onCreated,
}: {
  mode: AuthMode;
  onModeChange: (mode: AuthMode) => void;
  onDone: () => void;
  invitedEmail?: string;
  onCreated?: (userId: string) => void;
}) {
  return (
    <AnimatePresence mode="wait" initial={false}>
      {mode === "sign-in" ? (
        <motion.div key="sign-in" {...stepMotion}>
          <SignInPanel onSwitch={() => onModeChange("sign-up")} onDone={onDone} invitedEmail={invitedEmail} />
        </motion.div>
      ) : (
        <motion.div key="sign-up" {...stepMotion}>
          <SignUpPanel
            onSwitch={() => onModeChange("sign-in")}
            onDone={onDone}
            invitedEmail={invitedEmail}
            onCreated={onCreated}
          />
        </motion.div>
      )}
    </AnimatePresence>
  );
}
