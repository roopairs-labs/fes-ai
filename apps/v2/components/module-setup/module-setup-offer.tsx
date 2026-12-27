"use client";

import { useEffect, useRef, useState } from "react";
import { useAuth } from "@clerk/nextjs";
import { IconMenu2, IconX } from "@tabler/icons-react";
import { AnimatePresence, motion } from "motion/react";

import { useComposerDraft } from "@/lib/composer-draft";
import {
  ALL_MODULES,
  MODULE_KEYS,
  NO_MODULES,
  perModule,
  saveLabel,
  savedMessage,
  shouldOfferSetup,
  type ModuleKey,
  type ModulePrefs,
  type ModulePrefsState,
} from "@/lib/module-preferences";
import { useModulePrefsState, useSaveModulePrefs } from "@/lib/module-preferences-data";
import { dismissalKey, useModuleSetupDismissed } from "@/lib/module-setup-dismissal";
import { useWorkspaceModules } from "@/lib/workspace-modules";
import { EASE_OUT, rise } from "@/lib/motion";
import { showToast } from "@/lib/toasts";
import { Button } from "../ui/button";
import { ModuleOption } from "./module-option";

/* The home chat's menu setup. It starts as one quiet chip under the
   composer, so a normal typed chat never meets more than that, and opens
   into the choice only when asked. Saving is the only write; "Not now"
   hides it on this device and leaves navigation as it was. */

const EXPAND = {
  initial: { opacity: 0, y: 6 },
  animate: { opacity: 1, y: 0 },
  exit: { opacity: 0, y: -4 },
  transition: { duration: 0.18, ease: EASE_OUT },
} as const;

export function ModuleSetupOfferView({
  expanded,
  allowed = ALL_MODULES,
  choice,
  pending,
  error,
  onExpand,
  onToggle,
  onSave,
  onDismiss,
}: {
  expanded: boolean;
  allowed?: ModulePrefs;
  choice: ModulePrefs;
  pending: boolean;
  error: string | null;
  onExpand: () => void;
  onToggle: (module: ModuleKey) => void;
  onSave: () => void;
  onDismiss: () => void;
}) {
  /* The chip leaves as the card arrives, so focus follows to the heading
     instead of falling back to the page. */
  const headingRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (expanded) headingRef.current?.focus();
  }, [expanded]);
  const offered = MODULE_KEYS.filter((module) => allowed[module]);

  return (
    <AnimatePresence mode="popLayout" initial={false}>
      {expanded ? (
        <motion.section
          key="choice"
          {...EXPAND}
          data-sidebar-setup-expanded
          aria-labelledby="module-setup-title"
          className="mt-4 rounded-2xl border border-border bg-surface p-4 text-left"
        >
          <h2
            ref={headingRef}
            id="module-setup-title"
            tabIndex={-1}
            className="text-[15px]/6 font-semibold tracking-tight outline-none"
          >
            What do you want in your menu?
          </h2>
          <p className="mt-0.5 text-[12.5px] text-muted-foreground">
            Chat is always here and Team stays put. Add the tools you use, or keep it chat only.
          </p>
          {/* Two to a row; an odd one out fills its own. */}
          <div
            className={
              offered.length > 1
                ? "mt-3 grid gap-2 sm:grid-cols-2 sm:[&>:last-child:nth-child(odd)]:col-span-2"
                : "mt-3 grid gap-2"
            }
          >
            {offered.map((module) => (
              <ModuleOption
                key={module}
                module={module}
                selected={choice[module]}
                disabled={pending}
                onToggle={() => onToggle(module)}
              />
            ))}
          </div>
          {error && (
            <p role="alert" className="mt-3 text-[12.5px] text-destructive">
              {error}
            </p>
          )}
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
            <span className="text-[12px] text-muted-foreground">Change it anytime in Settings.</span>
            <div className="flex max-w-full flex-wrap gap-2">
              <Button variant="ghost" disabled={pending} onClick={onDismiss}>
                Not now
              </Button>
              <Button disabled={pending} onClick={onSave}>
                {saveLabel(choice)}
              </Button>
            </div>
          </div>
        </motion.section>
      ) : (
        <motion.div key="chip" {...rise(0.04)} data-sidebar-setup-chip className="mt-4 flex justify-center">
          <div className="flex h-8 items-center rounded-full bg-well text-[13px] text-foreground-soft">
            <button
              type="button"
              onClick={onExpand}
              className="flex h-full cursor-pointer items-center gap-1.5 rounded-full pr-1.5 pl-3 transition-colors duration-150 hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
            >
              <IconMenu2 size={15} className="shrink-0" />
              Set up your menu
            </button>
            <button
              type="button"
              onClick={onDismiss}
              aria-label="Hide menu setup"
              className="mr-1 flex size-6 cursor-pointer items-center justify-center rounded-full transition-colors duration-150 hover:bg-accent hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
            >
              <IconX size={13} />
            </button>
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

/** Mount on the home chat only (never a thread or incognito); it decides
 *  for itself whether the member has anything to set up. */
export function ModuleSetupOffer() {
  const state = useModulePrefsState();
  const { userId } = useAuth();
  const allowed = useWorkspaceModules();
  const scope = dismissalKey(userId, state.kind === "ineligible" ? null : state.workspaceId);
  if (!scope || allowed.kind !== "ready" || !MODULE_KEYS.some((module) => allowed[module])) return null;
  return <ScopedSetupOffer key={scope} scope={scope} state={state} allowed={allowed} />;
}

function ScopedSetupOffer({ scope, state, allowed }: { scope: string; state: ModulePrefsState; allowed: ModulePrefs }) {
  const save = useSaveModulePrefs();
  const [dismissed, dismiss] = useModuleSetupDismissed(scope);
  const draft = useComposerDraft();
  const [expanded, setExpanded] = useState(false);
  /* Starts chat only: the person adds what they use. */
  const [selected, setChoice] = useState<ModulePrefs>(NO_MODULES);
  const choice = perModule((module) => allowed[module] && selected[module]);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  if (!shouldOfferSetup({ state, dismissed, draft, expanded })) return null;

  const onSave = async () => {
    setPending(true);
    setError(null);
    try {
      /* A tool an admin has turned off wasn't offered, so nobody chose to hide
         it. It's in the menu once it's on again. */
      await save({ kind: "setup", ...perModule((module) => !allowed[module] || choice[module]) });
      /* The saved choice arrives through the query and this offer leaves. */
      if (mounted.current) showToast(savedMessage(choice));
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setPending(false);
    }
  };

  return (
    <ModuleSetupOfferView
      expanded={expanded}
      allowed={allowed}
      choice={choice}
      pending={pending}
      error={error}
      onExpand={() => setExpanded(true)}
      onToggle={(module) => setChoice((current) => ({ ...current, [module]: !current[module] }))}
      onSave={() => void onSave()}
      onDismiss={dismiss}
    />
  );
}
