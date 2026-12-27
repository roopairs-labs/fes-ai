"use client";

import { useEffect, useId, useRef, useState } from "react";
import {
  IconArrowLeft,
  IconCheck,
  IconPaperclip,
  IconX,
} from "@tabler/icons-react";
import { AnimatePresence, motion } from "motion/react";

import type { FileLike } from "@/lib/attachments";
import { EASE_OUT, pinRasterPath, SHED_BLUR } from "@/lib/motion";
import type {
  ComposerQuestion,
  QuestionAnswer,
  QuestionSpec,
} from "@/lib/questions";
import type { AttachmentDraft } from "@/lib/use-attachments";
import { cn } from "@/lib/utils";
import { ComposerAttachments } from "./composer-attachments";
import { SquishButton } from "./squish-button";

/* The composer's question face: whirl asked something via askUserQuestion
   and the pill morphs into this stepper — one step per question, radio or
   checkbox rows for choices (with a "Something else…" free-text row),
   a short text field, or an attach zone. Done hands the answers back to
   the composer, which sends them as the follow-up message. */

/** Step pages slide toward the travel direction, like the store modal. */
const stepVariants = {
  initial: (direction: number) => ({
    opacity: 0,
    x: 16 * direction,
    filter: "blur(4px)",
  }),
  animate: {
    opacity: 1,
    x: 0,
    filter: "blur(0px)",
    transitionEnd: SHED_BLUR,
  },
  exit: (direction: number) => ({
    opacity: 0,
    x: -16 * direction,
    filter: "blur(4px)",
  }),
};

const STEP_TRANSITION = { duration: 0.22, ease: EASE_OUT } as const;

type StepDraft = {
  selected: string[];
  otherOn: boolean;
  otherText: string;
  text: string;
};

const EMPTY_DRAFT: StepDraft = {
  selected: [],
  otherOn: false,
  otherText: "",
  text: "",
};

/** The slice of useAttachments the form drives — the instance itself lives
 * in the composer so window-level drops can reach it there too. */
export type QuestionFormAttachments = {
  drafts: AttachmentDraft[];
  addFiles: (files: Iterable<File>) => void;
  remove: (id: string) => void;
};

export function QuestionForm({
  question,
  attachments,
  rejectionFor,
  onDismiss,
  onSubmit,
}: {
  question: ComposerQuestion;
  attachments: QuestionFormAttachments;
  rejectionFor: (file: FileLike) => string | null;
  onDismiss: () => void;
  /** Receives the final answers; the composer resolves uploads + sends. */
  onSubmit: (answers: QuestionAnswer[]) => void | Promise<void>;
}) {
  const { questions } = question;
  const [step, setStep] = useState(0);
  const [drafts, setDrafts] = useState<Record<string, StepDraft>>({});
  const [submitting, setSubmitting] = useState(false);
  const directionRef = useRef(1);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const current = questions[Math.min(step, questions.length - 1)];
  const draft = drafts[current.id] ?? EMPTY_DRAFT;
  const multiStep = questions.length > 1;
  const lastStep = step === questions.length - 1;
  const questionId = `${useId()}${current.id}`;

  /* Each question takes focus as it appears, so a screen reader reads it and
     nobody is left on a control that has just gone. Someone typing outside the
     composer keeps their place. Found by id, not ref: Back can bring a step in
     again while it is still sliding out, and nothing mounts then. */
  useEffect(() => {
    const target = document.getElementById(questionId);
    const focused = document.activeElement;
    const inComposer = target?.closest(".chat-dock")?.contains(focused);
    /* A caret left in a box that goes away lands on whatever is near it, and
       the Orca screen reader then reads the question's name twice. */
    if (inComposer) getSelection()?.removeAllRanges();
    if (inComposer || focused === document.body) {
      target?.focus({ preventScroll: true });
    }
  }, [questionId]);

  const patchDraft = (id: string, updates: Partial<StepDraft>) =>
    setDrafts((prev) => ({
      ...prev,
      [id]: { ...(prev[id] ?? EMPTY_DRAFT), ...updates },
    }));

  const goTo = (next: number) => {
    directionRef.current = next > step ? 1 : -1;
    setStep(next);
  };

  const hasInvalidFiles = attachments.drafts.some(
    (file) => file.status === "error" || rejectionFor(file) !== null,
  );

  const canAdvance = (() => {
    const other = draft.otherOn && draft.otherText.trim().length > 0;
    switch (current.type) {
      case "single":
      case "multi":
        return draft.selected.length > 0 || other;
      case "text":
        return draft.text.trim().length > 0;
      case "attachment":
        return !hasInvalidFiles;
    }
  })();

  const buildAnswers = (): QuestionAnswer[] =>
    questions.map((entry) => {
      const own = drafts[entry.id] ?? EMPTY_DRAFT;
      if (entry.type === "text") {
        const text = own.text.trim();
        return text ? { id: entry.id, text } : { id: entry.id, skipped: true };
      }
      if (entry.type === "attachment") {
        const names = attachments.drafts
          .filter((file) => file.status !== "error")
          .map((file) => file.name);
        return names.length > 0
          ? { id: entry.id, attachments: names }
          : { id: entry.id, skipped: true };
      }
      const other = own.otherOn ? own.otherText.trim() : "";
      if (own.selected.length === 0 && !other) {
        return { id: entry.id, skipped: true };
      }
      return {
        id: entry.id,
        ...(own.selected.length > 0 ? { selected: own.selected } : {}),
        ...(other ? { text: other } : {}),
      };
    });

  const advance = async () => {
    if (!canAdvance || submitting) return;
    if (!lastStep) {
      goTo(step + 1);
      return;
    }
    setSubmitting(true);
    try {
      await onSubmit(buildAnswers());
    } catch {
      /* The composer already surfaced the failure (toast); everything
         chosen stays put for another go. */
      setSubmitting(false);
    }
  };

  const chooseOption = (label: string) => {
    if (current.type === "single") {
      patchDraft(current.id, { selected: [label], otherOn: false });
      return;
    }
    patchDraft(current.id, {
      selected: draft.selected.includes(label)
        ? draft.selected.filter((entry) => entry !== label)
        : [...draft.selected, label],
    });
  };

  const stepLabel = multiStep
    ? `${step + 1} of ${questions.length}${
        current.header ? ` · ${current.header}` : ""
      }`
    : (current.header ?? "Quick question");

  return (
    <form
      /* Or the browser would offer old answers to new questions. */
      autoComplete="off"
      onSubmit={(event) => {
        event.preventDefault();
        void advance();
      }}
      className="p-3"
    >
      <div className="flex items-center justify-between pb-1 pl-1">
        <span className="text-[12.5px]/4 font-medium text-muted-foreground">
          {stepLabel}
        </span>
        <button
          type="button"
          aria-label="Dismiss and type your own reply"
          title="Dismiss and type your own reply"
          onClick={onDismiss}
          className="flex size-7 cursor-pointer items-center justify-center rounded-full text-muted-foreground transition-[background-color,color] duration-150 hover:bg-black/[0.05] hover:text-foreground dark:hover:bg-white/[0.06]"
        >
          <IconX size={15} stroke={2.5} />
        </button>
      </div>

      <AnimatePresence
        mode="popLayout"
        initial={false}
        custom={directionRef.current}
      >
        <motion.div
          key={current.id}
          custom={directionRef.current}
          variants={stepVariants}
          initial="initial"
          animate="animate"
          exit="exit"
          transition={STEP_TRANSITION}
          transformTemplate={pinRasterPath}
          /* The question goes inside its group, so that someone who arrows on
             from it with a screen reader reaches the first answer. */
          {...(current.type !== "text" && {
            id: questionId,
            tabIndex: -1,
            role: current.type === "single" ? "radiogroup" : "group",
            "aria-label": current.prompt,
          })}
          className="outline-none"
        >
          <p className="px-1 pb-2.5 text-[15px]/6 font-medium text-foreground">
            {current.prompt}
          </p>

          {(current.type === "single" || current.type === "multi") && (
            <div className="flex flex-col gap-1">
              {(current.options ?? []).map((option) => (
                <ChoiceRow
                  key={option.label}
                  type={current.type as "single" | "multi"}
                  name={current.id}
                  label={option.label}
                  description={option.description}
                  selected={draft.selected.includes(option.label)}
                  onChange={() => chooseOption(option.label)}
                />
              ))}
              {current.allowOther !== false && (
                <ChoiceRow
                  type={current.type as "single" | "multi"}
                  name={current.id}
                  label="Something else…"
                  selected={draft.otherOn}
                  onChange={() =>
                    current.type === "single"
                      ? patchDraft(current.id, {
                          selected: [],
                          otherOn: true,
                        })
                      : patchDraft(current.id, { otherOn: !draft.otherOn })
                  }
                >
                  {(clicked) =>
                    draft.otherOn && (
                      <input
                        /* Not from the keyboard, or nobody could arrow past
                           the option. */
                        autoFocus={clicked}
                        aria-label="Something else…"
                        value={draft.otherText}
                        placeholder="Tell FES AI what you have in mind"
                        onChange={(event) =>
                          patchDraft(current.id, {
                            otherText: event.target.value,
                          })
                        }
                        className="relative -mx-1.5 mt-0.5 -mb-0.5 box-content w-full rounded-md bg-transparent px-1.5 py-0.5 text-sm caret-foreground outline-none transition-shadow placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring"
                      />
                    )
                  }
                </ChoiceRow>
              )}
            </div>
          )}

          {current.type === "text" && (
            <input
              id={questionId}
              aria-label={current.prompt}
              value={draft.text}
              placeholder={current.placeholder ?? "Type your answer"}
              onChange={(event) =>
                patchDraft(current.id, { text: event.target.value })
              }
              className="w-full rounded-xl px-3 py-2.5 text-[15px]/6 caret-foreground shadow-[inset_0_0_0_1px_var(--well-outline)] outline-none transition-shadow duration-150 placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring"
            />
          )}

          {current.type === "attachment" && (
            <div>
              <div className="flex items-center gap-2.5 px-1">
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="raised flex h-9 shrink-0 cursor-pointer items-center gap-2 rounded-full border border-border bg-surface px-4 text-[13.5px]/4 font-medium text-muted-foreground transition-[background-color,color,scale] duration-150 hover:text-foreground active:scale-95"
                >
                  <IconPaperclip size={15} />
                  Attach files
                </button>
                <span className="text-[12.5px]/4 text-muted-foreground">
                  or drop them anywhere
                </span>
              </div>
              <input
                ref={fileInputRef}
                type="file"
                multiple
                hidden
                onChange={(event) => {
                  if (event.target.files?.length) {
                    attachments.addFiles(event.target.files);
                  }
                  event.target.value = "";
                }}
              />
              {attachments.drafts.length > 0 && (
                <div className="pt-2">
                  <ComposerAttachments
                    drafts={attachments.drafts}
                    rejectionFor={rejectionFor}
                    onRemove={(id) => {
                      attachments.remove(id);
                      /* The button just pressed goes with its file. */
                      document.getElementById(questionId)?.focus();
                    }}
                  />
                </div>
              )}
            </div>
          )}
        </motion.div>
      </AnimatePresence>

      <div className="flex items-center justify-between pt-3">
        <button
          type="button"
          onClick={() => goTo(step - 1)}
          className={cn(
            "flex h-9 cursor-pointer items-center gap-1 rounded-full px-3 text-[13.5px]/4 font-medium text-muted-foreground transition-[background-color,color,opacity] duration-150 hover:bg-black/[0.05] hover:text-foreground dark:hover:bg-white/[0.06]",
            step === 0 && "pointer-events-none opacity-0",
          )}
          aria-hidden={step === 0}
          tabIndex={step === 0 ? -1 : 0}
        >
          <IconArrowLeft size={15} stroke={2.5} />
          Back
        </button>
        {/* Off with aria-disabled, not disabled: that would drop the focus of
            whoever pressed it, and a failed send would leave them nowhere. */}
        <SquishButton
          type="submit"
          aria-disabled={!canAdvance || submitting}
          className="h-9 rounded-full px-4 py-0 text-[13.5px]/4 aria-disabled:scale-100 aria-disabled:cursor-default aria-disabled:bg-primary aria-disabled:opacity-40"
        >
          {submitting ? "Sending…" : lastStep ? "Done" : "Next"}
          {!submitting && lastStep && <IconCheck size={15} stroke={2.5} />}
        </SquishButton>
      </div>
    </form>
  );
}

/** One selectable row: a radio dot or checkbox, the label, an optional
 * clarifying line, and (for "Something else…") a text input under them. */
function ChoiceRow({
  type,
  name,
  label,
  description,
  selected,
  onChange,
  children,
}: {
  type: "single" | "multi";
  name: string;
  label: string;
  description?: string;
  selected: boolean;
  onChange: () => void;
  /** Told whether a mouse or a finger chose the row, rather than a key. */
  children?: (clicked: boolean) => React.ReactNode;
}) {
  const id = useId();
  /* The click count of whatever last chose the row, which is 0 for a key. */
  const [clicks, setClicks] = useState<number>();
  return (
    <div
      className={cn(
        "relative flex w-full items-start gap-2.5 rounded-xl px-3 py-2 text-left transition-[background-color] duration-150",
        /* Selection is a quiet tint — the primary ink lives in the radio
           dot / checkbox, never a full-row fill. */
        selected
          ? "bg-[color-mix(in_oklch,var(--well),var(--foreground)_7%)]"
          : "hover:bg-[color-mix(in_oklch,var(--well),var(--foreground)_4%)]",
      )}
    >
      {/* See-through and as big as the row, so a click anywhere lands on it
          and its focus ring goes round the row. */}
      <input
        type={type === "single" ? "radio" : "checkbox"}
        name={name}
        aria-labelledby={id}
        checked={selected}
        onClick={(event) => setClicks(event.detail)}
        onChange={onChange}
        className={cn(
          "absolute inset-0 size-full cursor-pointer appearance-none rounded-xl ring-ring outline-none focus-visible:ring-2",
          /* Safari leaves :focus-visible off when an arrow key moves from one
             radio button to the next. */
          clicks === 0 && "focus:ring-2",
        )}
      />
      {type === "single" ? (
        <span
          aria-hidden
          className={cn(
            "mt-1 flex size-4 shrink-0 items-center justify-center rounded-full border transition-[border-color] duration-150",
            selected ? "border-primary" : "border-border",
          )}
        >
          {selected && <span className="size-2 rounded-full bg-primary" />}
        </span>
      ) : (
        <span
          aria-hidden
          className={cn(
            "mt-1 flex size-4 shrink-0 items-center justify-center rounded-[5px] border transition-[background-color,border-color] duration-150",
            selected ? "border-primary bg-primary" : "border-border",
          )}
        >
          {selected && (
            <IconCheck
              size={12}
              stroke={3.5}
              className="text-primary-foreground"
            />
          )}
        </span>
      )}
      <span className="min-w-0 flex-1">
        {/* Hidden, because a screen reader has already read it as the name of
            the option. */}
        <span id={id} aria-hidden className="block">
          <span className="block text-sm font-medium text-foreground">
            {label}
          </span>
          {description && (
            <span className="mt-0.5 block text-[12.5px]/4 text-muted-foreground">
              {description}
            </span>
          )}
        </span>
        {children?.(Boolean(clicks))}
      </span>
    </div>
  );
}
