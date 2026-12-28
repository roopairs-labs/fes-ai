"use client";

import { useState } from "react";
import { IconPhoto } from "@tabler/icons-react";

import { formatSize } from "@/lib/attachments";
import type { MessageAttachment } from "@/lib/messages";
import { ImageLightbox } from "@/components/ui/image-lightbox";
import { fileGlyph, fileLabel } from "../composer-attachments";
import { DetailChip } from "./detail-chip";

/* Read-only chips for attachments already sent with a message — the
   composer tray's chips minus the remove button and progress. Images show
   as thumbs (click for a large view), everything else as a flat file
   chip. */

const GLYPH = "shrink-0 text-muted-foreground";

/** A file from a shared chat has no size or kind to show, only why it isn't here. */
function fileDetail({ name, type, size, skippedReason }: MessageAttachment) {
  if (size === 0 && skippedReason) return skippedReason;
  return `${fileLabel(name, type)} · ${formatSize(size)}`;
}

function ImageThumb({ attachment }: { attachment: MessageAttachment }) {
  const [open, setOpen] = useState(false);
  if (!attachment.url) return null;
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        title={attachment.name}
        aria-label={`View ${attachment.name}`}
        className="block cursor-zoom-in"
      >
        {/* eslint-disable-next-line @next/next/no-img-element -- Convex storage URL */}
        <img
          src={attachment.url}
          alt={attachment.name}
          className="h-24 w-auto min-w-16 max-w-56 rounded-[14px] object-cover ring-1 ring-black/[0.06] dark:ring-white/[0.08]"
        />
      </button>
      <ImageLightbox
        src={attachment.url}
        alt={attachment.name}
        open={open}
        onOpenChange={setOpen}
      />
    </>
  );
}

export function MessageAttachments({
  attachments,
}: {
  attachments: MessageAttachment[];
}) {
  if (attachments.length === 0) return null;
  return (
    <div className="flex flex-wrap justify-end gap-2">
      {attachments.map((attachment) =>
        attachment.type.startsWith("image/") && attachment.url ? (
          <ImageThumb key={attachment.id} attachment={attachment} />
        ) : (
          <DetailChip
            key={attachment.id}
            icon={
              attachment.type.startsWith("image/") ? (
                <IconPhoto size={20} stroke={1.8} className={GLYPH} />
              ) : (
                fileGlyph(attachment.name, attachment.type, GLYPH)
              )
            }
            name={attachment.name}
            detail={fileDetail(attachment)}
          />
        ),
      )}
    </div>
  );
}
