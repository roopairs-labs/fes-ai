"use client";

import { useState } from "react";
import { IconCheck, IconCopy } from "@tabler/icons-react";

/* The server address with a copy button. The address stays selectable text,
   so it still works when the clipboard is blocked. */
export function CopyUrl({ url }: { url: string }) {
  const [copied, setCopied] = useState(false);
  const [failed, setFailed] = useState(false);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      setFailed(false);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      setFailed(true);
    }
  };

  const Glyph = copied ? IconCheck : IconCopy;

  return (
    <div>
      <div className="flex items-center gap-2 rounded-2xl bg-white p-2 pl-4 ring-1 ring-black/10 dark:bg-white/5 dark:ring-white/12">
        <code
          data-testid="connect-url"
          className="min-w-0 flex-1 select-all truncate font-mono text-[14px] text-neutral-900 dark:text-neutral-100"
        >
          {url}
        </code>
        <button
          type="button"
          onClick={() => void copy()}
          aria-label={copied ? "Address copied" : "Copy address"}
          className="inline-flex h-9 shrink-0 cursor-pointer items-center gap-1.5 rounded-full bg-[#0c82f2] px-4 text-sm font-medium text-white transition hover:bg-[#0b76dc] active:scale-[0.97]"
        >
          <Glyph size={14} stroke={2} />
          {copied ? "Copied" : "Copy"}
        </button>
      </div>
      <p aria-live="polite" className="mt-2 min-h-[1lh] text-[13px] text-neutral-500">
        {failed ? "Couldn't copy. Select the address and copy it by hand." : ""}
      </p>
    </div>
  );
}
