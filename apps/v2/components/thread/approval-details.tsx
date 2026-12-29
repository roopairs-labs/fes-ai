"use client";

import { useId, useState } from "react";
import { IconAlertTriangleFilled, IconChevronDown } from "@tabler/icons-react";
import { AnimatePresence, motion, useIsPresent, useReducedMotion } from "motion/react";

import { approvalDetails, type ClosedText } from "@/lib/approval-details";
import type { MessagePhase } from "@/lib/messages";
import { EASE_OUT } from "@/lib/motion";
import { claimScrollIntent } from "@/lib/scroll-intent";
import { cn } from "@/lib/utils";

type ExactCallProps = {
  phase: Pick<MessagePhase, "tool" | "server" | "arguments" | "partialApproval">;
  /** Whether to say what the codes are, when the card doesn't already. */
  explainCodes: boolean;
};

/** The exact call on an approval card, closed until someone asks for it. */
export function ApprovalDetails(props: ExactCallProps) {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  return (
    <div className="mt-2 min-w-0">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        onClick={(event) => {
          claimScrollIntent(event.currentTarget);
          setOpen(!open);
        }}
        className="flex cursor-pointer items-center gap-0.5 rounded-sm py-0.5 text-[12px]/4 font-medium text-muted-foreground transition-colors duration-150 hover:text-foreground coarse:py-2.5"
      >
        {open ? "Hide details" : "Show details"}
        <IconChevronDown
          size={12}
          className={cn("shrink-0 transition-transform duration-150", open && "rotate-180")}
        />
      </button>
      <AnimatePresence initial={false}>
        {open ? <DetailsPanel {...props} id={panelId} /> : null}
      </AnimatePresence>
    </div>
  );
}

function DetailsPanel({ id, ...props }: ExactCallProps & { id: string }) {
  const present = useIsPresent();
  const reduceMotion = useReducedMotion();
  return (
    <motion.div
      id={id}
      inert={!present}
      initial={{ height: 0, opacity: 0 }}
      animate={{ height: "auto", opacity: 1 }}
      exit={{ height: 0, opacity: 0 }}
      transition={{ duration: reduceMotion ? 0 : 0.2, ease: EASE_OUT }}
      className="overflow-hidden"
    >
      <ExactCall {...props} />
    </motion.div>
  );
}

/** The tool's own name and the exact values. The box is as tall as what it
 *  says, and long text opens in place. */
export function ExactCall({ phase, explainCodes }: ExactCallProps) {
  const details = approvalDetails(phase.arguments);
  return (
    <>
      <p className="mt-1 min-w-0 text-[12px]/4 text-muted-foreground [overflow-wrap:anywhere]">
        {phase.partialApproval ? "Original request: " : "Runs "}<span className="font-medium">{phase.tool}</span>
        {phase.server ? (
          <>
            {" "}on <span className="font-medium">{phase.server}</span>
          </>
        ) : null}
        {details ? " with:" : "."}
      </p>
      {phase.partialApproval ? (
        <p className="mt-1 text-[12px]/4 text-muted-foreground">Only approved changes can be sent, along with the fixed fields.</p>
      ) : null}
      {details ? (
        <pre className="mt-2 min-w-0 max-w-full rounded-lg bg-background/60 px-3 py-2 font-mono text-[12px]/5 whitespace-pre-wrap [line-break:anywhere] text-muted-foreground">
          {details.parts.map((part, at) => (typeof part === "string" ? part : <RestOfText key={at} {...part} />))}
        </pre>
      ) : null}
      {details?.code && explainCodes ? <HiddenCharactersNote code={details.code} /> : null}
    </>
  );
}

export function HiddenCharactersNote({ code }: { code: string }) {
  return (
    <p className="mt-1.5 flex min-w-0 items-start gap-1.5 text-[12px]/4 text-amber-700 dark:text-amber-300">
      <IconAlertTriangleFilled size={13} className="mt-px shrink-0" />
      <span className="min-w-0">
        Hidden characters are shown as codes, like <span className="font-mono">{code}</span>.
      </span>
    </p>
  );
}

/** The end of a long text, which opens where it is. */
export function RestOfText({ rest, count }: ClosedText) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <span hidden={!open}>{rest}</span>
      {open ? " " : "… "}
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="cursor-pointer font-sans font-medium text-foreground underline-offset-2 hover:underline coarse:py-2"
      >
        {open ? "Show less" : `Show ${count.toLocaleString("en-US")} more characters`}
      </button>
    </>
  );
}
