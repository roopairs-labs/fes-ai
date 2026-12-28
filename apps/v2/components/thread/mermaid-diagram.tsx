"use client";

import { useEffect, useMemo, useState, type CSSProperties } from "react";
import { IconArrowUpRight, IconCheck, IconCopy, IconSitemap } from "@tabler/icons-react";
import type { CustomRendererProps } from "streamdown";

import { firstPartyImageOrigins } from "@/lib/image-safety";
import { svgForNewTab } from "@/lib/mermaid-open";
import { mermaidSourceIsSafe, sanitizeMermaidSvg } from "@/lib/mermaid-safety";
import { renderMermaidInFrame } from "@/lib/mermaid-sandbox";
import { useIsDark } from "@/lib/theme";
import { LinkGuard } from "./link-guard";

const IMAGE_ORIGINS = firstPartyImageOrigins();

/* In a narrow chat, as on a phone, a diagram doesn't shrink below this share of
   the size it was drawn at: its 16px words stay above 11px, and the box scrolls
   instead. */
const SMALLEST = 0.7;

function smallestWidth(svg: string) {
  const drawn = Number(/ viewBox="[-\d.]+ [-\d.]+ ([\d.]+) [\d.]+"/.exec(svg)?.[1]);
  return drawn > 0 ? `${Math.round(drawn * SMALLEST)}px` : "0";
}

async function draw(code: string, dark: boolean) {
  // Outside images would load on render (lib/mermaid-safety.ts): such a
  // diagram is shown as source instead.
  if (!mermaidSourceIsSafe(code, IMAGE_ORIGINS)) return null;
  // Mermaid runs in a frame with no network (lib/mermaid-frame.ts), and its
  // SVG is scrubbed again before it reaches the page.
  const svg = await renderMermaidInFrame(code, dark);
  return svg ? sanitizeMermaidSvg(svg, IMAGE_ORIGINS) : null;
}

export function MermaidDiagram({
  code,
  isIncomplete,
}: CustomRendererProps) {
  const dark = useIsDark();
  const [svg, setSvg] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void draw(code, dark).then((result) => {
        if (cancelled) return;
        if (result) {
          setSvg(result);
          setFailed(false);
        } else if (!isIncomplete) {
          setFailed(true);
        }
      });
    }, 180);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [code, dark, isIncomplete]);

  const open = useMemo(() => {
    if (!svg) return undefined;
    return () => {
      const url = URL.createObjectURL(new Blob([svgForNewTab(svg, dark)], { type: "image/svg+xml" }));
      window.open(url, "_blank", "noopener");
      window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
    };
  }, [svg, dark]);

  return (
    <div className="@container my-3 overflow-hidden rounded-xl border border-border">
      <div className="flex h-10 items-center gap-2 border-b border-border bg-muted/35 px-3">
        <IconSitemap size={15} className="text-muted-foreground" />
        <span className="min-w-0 flex-1 truncate text-xs font-medium">
          {failed && !svg ? "Diagram couldn’t be drawn" : "Diagram"}
        </span>
        <button
          type="button"
          aria-label="Copy diagram source"
          onClick={() => {
            void navigator.clipboard.writeText(code);
            setCopied(true);
            window.setTimeout(() => setCopied(false), 1200);
          }}
          className="rounded-md p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
        >
          {copied ? <IconCheck size={14} /> : <IconCopy size={14} />}
        </button>
        {open && (
          <button
            type="button"
            aria-label="Open diagram in a new tab"
            onClick={open}
            className="rounded-md p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            <IconArrowUpRight size={14} />
          </button>
        )}
      </div>
      {svg ? (
        <LinkGuard
          className="flex justify-center-safe overflow-x-auto p-4 [&_svg]:h-auto [&_svg]:max-w-full @max-lg:[&>svg]:min-w-(--smallest)"
          style={{ "--smallest": smallestWidth(svg) } as CSSProperties}
          dangerouslySetInnerHTML={{ __html: svg }}
        />
      ) : failed ? (
        <pre className="p-3 text-xs whitespace-pre-wrap wrap-anywhere"><code>{code}</code></pre>
      ) : (
        <div className="h-28 animate-pulse bg-muted/40" />
      )}
    </div>
  );
}
