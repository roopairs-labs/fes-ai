"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  IconArrowUp,
  IconCheck,
  IconCopy,
  IconPencil,
  IconX,
} from "@tabler/icons-react";

import { SquishButton } from "@/components/squish-button";
import type { ChatMessage } from "@/lib/messages";
import { MessageActionButton } from "./message-action-button";
import { MessageAttachments } from "./message-attachments";
import { findPurchaseRequests, parseQuantity } from "./purchase-request";
import { PurchaseTurn } from "./purchase-request-review";
import { PurchaseRequestCta } from "./purchase-request-cta";
import { reviewQty, wantsStoreSearch } from "./store-search";
import { StoreSearchEntry } from "./store-search-panel";

/* One user turn: attachments up top, then the prompt in a well-toned
   capsule hugging the right edge. Plain text on purpose — prompts aren't
   markdown, and rendering them as such mangles code pastes.

   Editing swaps the capsule for an in-place editor; saving resends from
   that point (the reply after it regenerates). */

export function UserMessage({
  message,
  onEdit,
  onEditStart,
}: {
  message: ChatMessage;
  /** Save an edited prompt (and regenerate the reply that follows).
   *  Absent (debug fixtures, signed-out views) hides the affordance.
   *  `opened` is what onEditStart returned when the editor opened. */
  onEdit?: (content: string, opened?: unknown) => void | Promise<unknown>;
  /** Snapshot what is being edited as the editor opens (a locked chat
   *  names it on save, so a change from another tab can't slip under). */
  onEditStart?: () => unknown;
}) {
  const [editing, setEditing] = useState(false);
  /* A save that was refused (the chat changed in another tab) reopens the
     editor with what the user typed, so nothing is lost. */
  const [keptText, setKeptText] = useState<string | null>(null);
  const openedRef = useRef<unknown>(undefined);
  const canEdit = onEdit !== undefined && message.content.length > 0;
  /* "buy two of these <link>" earns a prefilled link to Orders — only for
     the prompt's owner (the edit affordance is the signal: shared views
     never get one) and never on a sealed row. */
  const owned = onEdit !== undefined && !message.sealed;
  const purchaseRequests = useMemo(
    () => (owned ? findPurchaseRequests(message.content) : []),
    [owned, message.content],
  );
  /* "where can I get a 45/5 capacitor" earns an explicit "Find in stores"
     button, link or no link, under the same ownership rule. */
  const storeSearchQty = useMemo(
    () =>
      owned && wantsStoreSearch(message.content)
        ? reviewQty(parseQuantity(message.content))
        : null,
    [owned, message.content],
  );

  return (
    <div className="group/msg flex min-w-0 flex-col items-end gap-2">
      {message.attachments && message.attachments.length > 0 && (
        <MessageAttachments attachments={message.attachments} />
      )}
      {editing && onEdit ? (
        <EditCard
          initial={message.content}
          startValue={keptText ?? message.content}
          onCancel={() => {
            setEditing(false);
            setKeptText(null);
          }}
          onSave={(content) => {
            setEditing(false);
            setKeptText(null);
            const saved = onEdit(content, openedRef.current);
            /* Refused (too long to save, chat changed elsewhere, offline):
               the editor comes back with what was typed, in every chat.
               The caller has already said why. */
            if (saved instanceof Promise) {
              saved.catch(() => {
                setKeptText(content);
                setEditing(true);
              });
            }
          }}
        />
      ) : (
        <>
          {message.content.length > 0 && (
            <div
              data-quotable="user"
              className="min-w-0 max-w-[85%] rounded-[20px] rounded-br-md bg-well px-3.5 py-2 text-[15px]/6 break-words whitespace-pre-wrap [overflow-wrap:anywhere] shadow-[inset_0_0_0_1px_var(--well-outline),inset_0_1px_0_0_var(--well-highlight)]"
            >
              {message.content}
            </div>
          )}
          <PurchaseTurn.Provider key={message.id} value={message.id}>
            {purchaseRequests.length > 0 && <PurchaseRequestCta requests={purchaseRequests} />}
            {storeSearchQty !== null && <StoreSearchEntry qty={storeSearchQty} />}
          </PurchaseTurn.Provider>
          <div className="-mt-1 flex items-center gap-0.5 opacity-0 transition-opacity duration-150 group-hover/msg:opacity-100 focus-within:opacity-100 coarse:opacity-100">
            {canEdit && (
              <MessageActionButton
                label="Edit message"
                onClick={() => {
                  openedRef.current = onEditStart?.();
                  setEditing(true);
                }}
              >
                <IconPencil size={15} />
              </MessageActionButton>
            )}
            <CopyAction text={message.content} />
          </div>
        </>
      )}
    </div>
  );
}

/* The in-place editor: the bubble opened up, wearing the composer's
   manners — content-fit width, Enter resends, a round arrow-up to send it
   off. Saving is a resend: the reply after this message runs again on the
   new words. */
function EditCard({
  initial,
  startValue = initial,
  onCancel,
  onSave,
}: {
  /** The prompt as saved: what counts as "unchanged". */
  initial: string;
  /** What the editor opens with (text kept from a refused save). */
  startValue?: string;
  onCancel: () => void;
  onSave: (content: string) => void;
}) {
  const [value, setValue] = useState(startValue);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
  }, []);

  const trimmed = value.trim();
  const canSave = trimmed.length > 0 && trimmed !== initial.trim();

  return (
    <div className="w-fit min-w-0 max-w-[85%] rounded-[20px] rounded-br-md bg-well p-2 shadow-[inset_0_0_0_1px_var(--well-outline),inset_0_1px_0_0_var(--well-highlight)]">
      {/* The classic mirror-in-a-grid: an invisible copy of the draft sets
          both width and height, the textarea just fills the cell — so the
          capsule hugs the words like the bubble it replaced. */}
      <div className="grid max-h-60 overflow-y-auto">
        <div
          aria-hidden
          className="invisible col-start-1 row-start-1 px-1.5 py-0.5 field-text break-words whitespace-pre-wrap [overflow-wrap:anywhere]"
        >
          {value}{" "}
        </div>
        <textarea
          ref={textareaRef}
          value={value}
          onChange={(event) => setValue(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.preventDefault();
              onCancel();
            } else if (event.key === "Enter" && !event.shiftKey) {
              event.preventDefault();
              if (canSave) onSave(trimmed);
              else onCancel();
            }
          }}
          aria-label="Edit message"
          className="col-start-1 row-start-1 block h-full w-full resize-none overflow-hidden bg-transparent px-1.5 py-0.5 field-text caret-foreground outline-none"
        />
      </div>
      <div className="mt-1.5 flex items-center justify-end gap-1.5">
        <button
          type="button"
          aria-label="Cancel edit"
          onClick={onCancel}
          className="flex size-8 cursor-pointer items-center justify-center rounded-full text-muted-foreground transition-colors duration-150 hover:bg-black/[0.05] hover:text-foreground dark:hover:bg-white/[0.06]"
        >
          <IconX size={16} />
        </button>
        <SquishButton
          aria-label="Save and resend"
          disabled={!canSave}
          onClick={() => onSave(trimmed)}
          className="size-8 shrink-0 justify-center rounded-full p-0 transition-[background-color,scale,opacity] disabled:pointer-events-none disabled:opacity-40"
        >
          <IconArrowUp size={16} stroke={2.5} />
        </SquishButton>
      </div>
    </div>
  );
}

function CopyAction({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  if (text.length === 0) return null;
  return (
    <MessageActionButton
      label="Copy message"
      tooltip={copied ? "Copied" : "Copy message"}
      onClick={() => {
        navigator.clipboard
          .writeText(text)
          .then(() => {
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
          })
          .catch(() => {});
      }}
    >
      {copied ? <IconCheck size={15} /> : <IconCopy size={15} />}
    </MessageActionButton>
  );
}
