"use client";

import { useState } from "react";
import { IconGitBranch, IconRestore } from "@tabler/icons-react";

import { ConfirmDialog } from "@/components/confirm-dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { MESSAGE_ACTION_CLASS } from "./message-action-button";

/* The per-message checkpoint control: one little branch icon opening a
   menu with the two ways to go on from here — copy the conversation up to
   this point into a new chat, or delete everything after it. Both confirm
   before doing anything. */

const ITEM = "gap-2 px-2 py-1.5";

export function CheckpointMenu({
  onBranch,
  onRollback,
}: {
  onBranch: () => void;
  /** Absent when there's nothing after this message to roll back. */
  onRollback?: () => void;
}) {
  const [confirming, setConfirming] = useState<"branch" | "rollback" | null>(
    null,
  );

  return (
    <>
      <DropdownMenu>
        <Tooltip>
          <TooltipTrigger
            render={
              <DropdownMenuTrigger
                aria-label="Start from here"
                className={`${MESSAGE_ACTION_CLASS} data-popup-open:bg-black/[0.05] data-popup-open:text-foreground dark:data-popup-open:bg-white/[0.06]`}
              />
            }
          >
            <IconGitBranch size={15} />
          </TooltipTrigger>
          <TooltipContent>Start from here</TooltipContent>
        </Tooltip>
        <DropdownMenuContent align="start" sideOffset={4} className="w-60 p-1">
          <DropdownMenuItem
            className={ITEM}
            onClick={() => setConfirming("branch")}
          >
            <IconGitBranch size={15} className="text-muted-foreground" />
            Copy to a new chat
          </DropdownMenuItem>
          {onRollback && (
            <DropdownMenuItem
              className={ITEM}
              variant="destructive"
              onClick={() => setConfirming("rollback")}
            >
              <IconRestore size={15} />
              Delete everything after this
            </DropdownMenuItem>
          )}
        </DropdownMenuContent>
      </DropdownMenu>

      <ConfirmDialog
        open={confirming === "branch"}
        onOpenChange={(open) => setConfirming(open ? "branch" : null)}
        title="Copy to a new chat?"
        message="Copies everything up to this message into a new chat and opens it. This chat stays as it is."
        confirmLabel="Copy"
        onConfirm={onBranch}
      />
      <ConfirmDialog
        open={confirming === "rollback"}
        onOpenChange={(open) => setConfirming(open ? "rollback" : null)}
        title="Delete everything after this?"
        message="All messages after this one will be deleted from this chat, along with any files made in them. This can't be undone. To keep them, use Copy to a new chat instead."
        confirmLabel="Delete"
        destructive
        onConfirm={() => onRollback?.()}
      />
    </>
  );
}
