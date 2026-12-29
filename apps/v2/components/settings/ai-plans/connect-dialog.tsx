"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { planNotice } from "@whirl/backend/convex/aiPlans/notice";
import { planName } from "@whirl/backend/convex/aiPlans/providers";
import type { AiPlanProvider } from "@whirl/backend/convex/aiPlans/tables";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useDeploymentFeatures } from "@/lib/deployment-features";
import { errorText } from "@/lib/integrations-data";
import { NOTICE_LINK, PAYING_FOR_AI_PATH } from "@/lib/paying-for-ai";
import { showToast } from "@/lib/toasts";
import { firstControl } from "./use-keep-focus";

/** The notice, the box to tick and the button that starts the sign-in. */
export function ConnectForm({
  provider,
  onConnect,
  onDone,
  onCancel,
  hasPage = false,
}: {
  provider: AiPlanProvider;
  onConnect: (provider: AiPlanProvider) => Promise<unknown>;
  onDone: () => void;
  onCancel: () => void;
  /** The page about paying for AI is there to link to. */
  hasPage?: boolean;
}) {
  const [agreed, setAgreed] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { paragraphs, agreement } = planNotice(provider);

  /* Someone who goes to another page while it's starting still has to hear if it failed. */
  const here = useRef(true);
  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
    };
  }, []);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!agreed || pending) return;
    setPending(true);
    setError(null);
    try {
      await onConnect(provider);
      if (here.current) onDone();
    } catch (cause) {
      const said = errorText(cause, `Couldn't start the sign-in to ${planName(provider)}. Try again in a moment.`);
      if (!here.current) return showToast(said);
      setError(said);
      setPending(false);
    }
  };

  return (
    <form onSubmit={submit}>
      <DialogHeader>
        <DialogTitle>Connect your {planName(provider)} plan</DialogTitle>
        {/* One description, so that a screen reader hears all of it. */}
        <DialogDescription render={<div />} className="space-y-2 leading-relaxed">
          {paragraphs.map((paragraph) => (
            <p key={paragraph}>{paragraph}</p>
          ))}
        </DialogDescription>
      </DialogHeader>
      {hasPage && (
        <a
          href={PAYING_FOR_AI_PATH}
          target="_blank"
          rel="noreferrer"
          className="mt-2 inline-block text-xs font-medium underline underline-offset-2 coarse:py-1.5"
        >
          {NOTICE_LINK}
          <span className="sr-only"> (opens in a new tab)</span>
        </a>
      )}
      <label className="mt-4 flex cursor-pointer items-start gap-2.5 text-sm coarse:py-1.5">
        <input
          type="checkbox"
          /* First in line, ahead of the link above it. */
          autoFocus
          checked={agreed}
          onChange={(event) => setAgreed(event.target.checked)}
          className="mt-0.5 size-4 shrink-0 accent-[var(--primary)] dark:scheme-dark coarse:size-5"
        />
        <span>{agreement}</span>
      </label>
      {error && (
        <p role="alert" className="mt-3 text-xs leading-relaxed text-destructive">
          {error}
        </p>
      )}
      <DialogFooter>
        <Button type="button" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
        <Button type="submit" disabled={!agreed || pending}>
          {pending ? "Starting…" : "Continue"}
        </Button>
      </DialogFooter>
    </form>
  );
}

/** Which plan is being asked about, and whether the dialog is up. The plan
 *  stays named while it fades out. */
export type Asking = { provider: AiPlanProvider; open: boolean };

export function ConnectDialog({
  asking,
  onConnect,
  onCancel,
  onClose,
}: {
  asking: Asking | null;
  onConnect: (provider: AiPlanProvider) => Promise<unknown>;
  /** Closed by the person, also while the sign-in is starting. */
  onCancel: (provider: AiPlanProvider) => void;
  onClose: () => void;
}) {
  /* Not for testers: the page is only there once a plan is on for everyone. */
  const { aiPlans } = useDeploymentFeatures();
  if (!asking) return null;
  const { provider, open } = asking;
  const cancel = () => {
    onCancel(provider);
    onClose();
  };
  return (
    <Dialog open={open} onOpenChange={(next) => !next && cancel()}>
      <DialogContent
        className="top-[12vh] max-h-[80dvh] overflow-y-auto"
        /* The button that opened this goes away once the sign-in starts. */
        finalFocus={() => firstControl(document.querySelector(`[data-plan="${provider}"]`)) ?? true}
      >
        <ConnectForm
          hasPage={Boolean(aiPlans?.length)}
          provider={provider}
          onConnect={onConnect}
          onDone={onClose}
          onCancel={cancel}
        />
      </DialogContent>
    </Dialog>
  );
}
