"use client";

import { useEffect, useRef, useState } from "react";
import {
  IconArrowUpRight,
  IconCircleCheckFilled,
  IconCopy,
  IconLink,
  IconLoader2,
  IconShare2,
  IconWorld,
} from "@tabler/icons-react";
import type { Id } from "@whirl/backend/convex/_generated/dataModel";

import { ConfirmDialog } from "@/components/confirm-dialog";
import { Button } from "@/components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  threadSharePath,
  threadShareUrl,
  threadTranscriptPath,
} from "@/lib/share";
import { useTeamAccess } from "@/lib/team-context";
import { useThreadActions, useThreadSummary } from "@/lib/threads";
import { showToast } from "@/lib/toasts";
import { TOOLBAR_PILL_CLASS } from "./toolbar-pill";

/* The thread share control: one pill that reads "Share" until a public
   link exists, then "Shared". The popover holds both faces — an explainer
   with a create button, and the manage view (link, copy, open, revoke).
   Revoking confirms first; the control says "Shared" until the server has
   turned the link off, and re-sharing mints a fresh token.

   The freshly-minted token rides in local state until the thread list
   query echoes it back, so the manage view never flickers empty. Keyed by
   threadId in the toolbar — a thread hop resets the bridge. */

const COPY_FLASH_MS = 1600;

export function ThreadShare({ threadId }: { threadId: string }) {
  /* Shares the sidebar's thread-list subscription; an old thread past its
     loaded pages is fetched on its own. */
  const audience = useTeamAccess()?.mode === "public"
    ? "Anyone with the link can view this chat."
    : "Any beta member with the link can view this chat, including people outside your company.";
  const thread = useThreadSummary(threadId, true);
  const { share, unshare } = useThreadActions();

  const [localShareId, setLocalShareId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [created, setCreated] = useState(false);
  const [copied, setCopied] = useState(false);
  const [confirmingStop, setConfirmingStop] = useState(false);
  const [stopping, setStopping] = useState(false);

  /* Kept past this point, it would outlive a link stopped in another tab. */
  if (thread?.shareId && localShareId !== null) setLocalShareId(null);
  const shareId = thread?.shareId ?? localShareId;
  const shared = shareId !== null && shareId !== undefined;

  /* "Create link" goes away once there is one, and the focus went with it. */
  const copyButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (created) copyButton.current?.focus();
  }, [created]);

  const createLink = async () => {
    setCreating(true);
    setCreated(false);
    try {
      const result = await share(threadId as Id<"threads">);
      setLocalShareId(result.shareId);
      setCreated(true);
    } catch {
      showToast("Couldn't create a share link. Try again?");
    } finally {
      setCreating(false);
    }
  };

  const copyLink = (id: string) => {
    navigator.clipboard
      .writeText(threadShareUrl(id))
      .then(() => {
        setCopied(true);
        setTimeout(() => setCopied(false), COPY_FLASH_MS);
      })
      .catch(() => {
        showToast("Copying is blocked. Select the link instead.");
      });
  };

  const stopSharing = async () => {
    setStopping(true);
    try {
      await unshare(threadId as Id<"threads">);
      setLocalShareId(null);
      showToast("Sharing stopped. The link no longer works.");
    } catch {
      showToast("Couldn't stop sharing. The link still works.");
    } finally {
      setStopping(false);
    }
  };

  return (
    <>
      <Popover onOpenChange={() => setCreated(false)}>
        <PopoverTrigger
          aria-label={shared ? "Manage the share link" : "Share this conversation"}
          className={TOOLBAR_PILL_CLASS}
        >
          {stopping ? (
            <IconLoader2 size={15} stroke={2} className="animate-spin" />
          ) : shared ? (
            <IconLink size={15} stroke={2} />
          ) : (
            <IconShare2 size={15} stroke={2} />
          )}
          {shared ? "Shared" : "Share"}
        </PopoverTrigger>
        <PopoverContent
          align="end"
          sideOffset={6}
          className="w-[min(20rem,calc(100vw-1.5rem))] p-3"
        >
          <span role="status" className="sr-only">
            {created && shared && "Link created"}
          </span>
          {shared ? (
            <div className="flex flex-col">
              <div className="flex items-start gap-2.5">
                <IconWorld
                  size={17}
                  className="mt-0.5 shrink-0 text-muted-foreground"
                />
                <div className="min-w-0">
                  <div className="text-[13.5px]/5 font-medium">
                    {audience}
                  </div>
                  <div className="mt-0.5 text-[12.5px]/4.5 text-muted-foreground">
                    A live, read-only copy of this conversation, with documents,
                    charts and visualizations included.
                  </div>
                </div>
              </div>
              <div className="mt-3 flex h-9 items-center gap-1 rounded-lg bg-well pr-1 pl-2.5 shadow-[inset_0_0_0_1px_var(--well-outline),inset_0_1px_0_0_var(--well-highlight)]">
                <span className="min-w-0 flex-1 truncate text-[12.5px]/4 text-muted-foreground select-all">
                  {threadShareUrl(shareId).replace(/^https?:\/\//, "")}
                </span>
                <button
                  ref={copyButton}
                  type="button"
                  aria-label="Copy share link"
                  title={copied ? "Copied" : "Copy link"}
                  onClick={() => copyLink(shareId)}
                  className="flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors duration-150 hover:bg-black/[0.05] hover:text-foreground dark:hover:bg-white/[0.06]"
                >
                  {copied ? (
                    <IconCircleCheckFilled
                      size={15}
                      className="text-emerald-500"
                    />
                  ) : (
                    <IconCopy size={15} stroke={2} />
                  )}
                </button>
              </div>
              <div className="mt-2.5 flex items-center justify-between">
                <div className="flex items-center gap-1">
                  <Button
                    variant="ghost"
                    size="sm"
                    nativeButton={false}
                    render={
                      <a
                        href={threadSharePath(shareId)}
                        target="_blank"
                        rel="noopener noreferrer"
                      />
                    }
                  >
                    Open
                    <IconArrowUpRight size={14} stroke={2} />
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    nativeButton={false}
                    render={
                      <a
                        href={threadTranscriptPath(shareId)}
                        target="_blank"
                        rel="noopener noreferrer"
                      />
                    }
                  >
                    Transcript
                    <IconArrowUpRight size={14} stroke={2} />
                  </Button>
                </div>
                <Button
                  variant="destructive"
                  size="sm"
                  disabled={stopping}
                  onClick={() => setConfirmingStop(true)}
                >
                  Stop sharing
                </Button>
              </div>
            </div>
          ) : (
            <div className="flex flex-col">
              <div className="text-[13.5px]/5 font-medium">
                Share this conversation
              </div>
              <p className="mt-1 text-[12.5px]/4.5 text-muted-foreground">
                {audience} The link shows live, read-only messages, documents,
                charts and visualizations. Thinking and sources stay private. So
                do company and product lists, weather, and the photos and files
                you sent, but readers see that one was there.
              </p>
              <Button
                className="mt-3 w-full"
                disabled={creating}
                onClick={createLink}
              >
                {creating ? (
                  <IconLoader2 size={15} className="animate-spin" />
                ) : (
                  <IconLink size={15} stroke={2} />
                )}
                Create link
              </Button>
            </div>
          )}
        </PopoverContent>
      </Popover>

      <ConfirmDialog
        open={confirmingStop}
        onOpenChange={setConfirmingStop}
        title="Stop sharing this conversation?"
        message="The link stops working right away for everyone who has it. Sharing again later creates a brand-new link."
        confirmLabel="Stop sharing"
        destructive
        onConfirm={stopSharing}
      />
    </>
  );
}
