"use client";

import { useEffect, useRef, useState } from "react";
import { IconCheck, IconCopy } from "@tabler/icons-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

const COPIED_MS = 1500;

/** One line of text with a button that copies it. When the browser refuses the
 *  copy, the text is selected instead, ready to be copied by hand. */
export function CopyField({ value, label, action }: { value: string; label: string; action: string }) {
  const field = useRef<HTMLInputElement>(null);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), COPIED_MS);
    return () => clearTimeout(timer);
  }, [copied]);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
    } catch {
      field.current?.select();
    }
  };

  return (
    <>
      <Input ref={field} readOnly value={value} aria-label={label} className="min-w-48 flex-1 font-mono text-[12px]" />
      <Button type="button" variant="outline" onClick={() => void copy()}>
        {copied ? <IconCheck /> : <IconCopy />}
        {copied ? "Copied" : action}
      </Button>
    </>
  );
}
