"use client";

import { useEffect, useState, type RefObject } from "react";

import { BLOCKED_SITES_LABEL } from "@/lib/html-frame-csp";
import { cn } from "@/lib/utils";

const MAX_NAMED = 3;

/** Adds a site the frame named. The name comes from the artifact's own code,
 *  so only something shaped like a host counts, and the list stays short. */
export function withSite(sites: string[], site: unknown): string[] {
  if (typeof site !== "string" || !/^[\w.-]{1,253}(:\d{1,5})?$/.test(site)) return sites;
  return sites.includes(site) || sites.length > MAX_NAMED ? sites : [...sites, site];
}

/** One line under an HTML artifact, naming the other sites it was kept from
 *  (lib/html-frame-csp.ts). Key it on the artifact, so an edited version
 *  starts without the old one's line. */
export function BlockedSites({
  frameRef,
  fill,
}: {
  frameRef: RefObject<HTMLIFrameElement | null>;
  fill: boolean;
}) {
  const [sites, setSites] = useState<string[]>([]);

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (event.source !== frameRef.current?.contentWindow) return;
      const data = event.data as { type?: string; site?: unknown } | null;
      if (data?.type !== "whirl-html-blocked") return;
      setSites((seen) => withSite(seen, data.site));
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [frameRef]);

  if (sites.length === 0) return null;
  return (
    <p
      role="status"
      className={cn(
        "shrink-0 border-t text-muted-foreground [overflow-wrap:anywhere]",
        fill
          ? "border-border px-4 py-2 text-[12px]/5"
          : "border-black/[0.05] px-3 py-2 text-[11.5px]/4 dark:border-white/[0.05]",
      )}
    >
      {BLOCKED_SITES_LABEL} {sites.slice(0, MAX_NAMED).join(", ")}
      {sites.length > MAX_NAMED ? " and more" : null}
    </p>
  );
}
