"use client";

import { useState } from "react";
import { IconX } from "@tabler/icons-react";
import { AnimatePresence, motion } from "motion/react";

import { Dialog, DialogClose, DialogContent } from "@/components/ui/dialog";
import { FesLogo } from "@/components/fes-logo";
import { stepMotion } from "./bits";
import { SignInPanel } from "./sign-in-panel";
import { SignUpPanel } from "./sign-up-panel";

type Mode = "sign-in" | "sign-up";

/* Where focus goes when the dialog closes: whatever had it when the dialog
   was asked to open. Read during that render because the email field takes
   focus as it mounts, before the dialog looks, and the dialog would then
   remember a field that is gone. */
function useOpener(open: boolean): HTMLElement | null {
  const [opener, setOpener] = useState<HTMLElement | null>(null);
  const [wasOpen, setWasOpen] = useState(false);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      const focused = document.activeElement;
      setOpener(
        focused instanceof HTMLElement && focused !== document.body
          ? focused
          : null,
      );
    }
  }
  return opener;
}

/* Custom Clerk auth (no prebuilt components): email + password with 2FA
   and password reset, email-code sign-up verification, and Google SSO.
   The panels own the flows; this is just the shell that swaps them. */
export function AuthModal({
  open,
  onOpenChange,
  initialMode = "sign-in",
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Which panel opens first: the private beta landing opens sign-up. */
  initialMode?: Mode;
}) {
  const [mode, setMode] = useState<Mode>(initialMode);
  const opener = useOpener(open);
  const close = () => onOpenChange(false);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        aria-label={mode === "sign-in" ? "Sign in to FES AI" : "Sign up for FES AI"}
        finalFocus={() => (opener?.isConnected ? opener : true)}
        className="top-1/2 max-h-[calc(100dvh-2rem)] -translate-y-1/2 overflow-y-auto p-6"
      >
        <DialogClose
          aria-label="Close"
          className="absolute top-3 right-3 flex size-8 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
        >
          <IconX size={16} />
        </DialogClose>
        <div className="flex justify-center pt-1 pb-5">
          <FesLogo size={36} />
        </div>
        <AnimatePresence mode="wait" initial={false}>
          {mode === "sign-in" ? (
            <motion.div key="sign-in" {...stepMotion}>
              <SignInPanel onSwitch={() => setMode("sign-up")} onDone={close} />
            </motion.div>
          ) : (
            <motion.div key="sign-up" {...stepMotion}>
              <SignUpPanel onSwitch={() => setMode("sign-in")} onDone={close} />
            </motion.div>
          )}
        </AnimatePresence>
      </DialogContent>
    </Dialog>
  );
}
