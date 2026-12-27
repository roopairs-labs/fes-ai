"use client";

import { useState } from "react";
import { IconAlertTriangleFilled } from "@tabler/icons-react";

import { approvalDetails, type ClosedText } from "@/lib/approval-details";

/** The exact call on an approval card. The box is as tall as what it says, and
 *  long text opens in place. */
export function ApprovalDetails({ raw }: { raw: string | undefined }) {
  const details = approvalDetails(raw);
  if (!details) return null;
  return (
    <>
      <pre className="mt-2 min-w-0 max-w-full rounded-lg bg-background/60 px-3 py-2 font-mono text-[12px]/5 whitespace-pre-wrap [line-break:anywhere] text-muted-foreground">
        {details.parts.map((part, at) => (typeof part === "string" ? part : <RestOfText key={at} {...part} />))}
      </pre>
      {details.code && (
        <p className="mt-1.5 flex min-w-0 items-start gap-1.5 text-[12px]/4 text-amber-700 dark:text-amber-300">
          <IconAlertTriangleFilled size={13} className="mt-px shrink-0" />
          <span className="min-w-0">
            Hidden characters are shown as codes, like <span className="font-mono">{details.code}</span>.
          </span>
        </p>
      )}
    </>
  );
}

function RestOfText({ rest, count }: ClosedText) {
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
