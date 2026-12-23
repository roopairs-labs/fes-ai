import type { ReactNode } from "react";
import { IconCircleCheckFilled, IconCircleDot } from "@tabler/icons-react";
import type { CompanyLocation, Evidence } from "@whirl/backend/convex/fes/schemas";

import { cn } from "@/lib/utils";
import { formatSeen, hoursLine, safeHref, telHref } from "./fes-format";
import { GREEN_TEXT } from "./fes-ui";

/* Row pieces for the profile panel, after the prototype's hairline rows
   (.crow, location rows and credential rows in fes-prototype/app.js). */

export function Rows({ children }: { children: ReactNode }) {
  return <div className="flex flex-col border-t border-border">{children}</div>;
}

export function Row({ left, right }: { left: ReactNode; right?: ReactNode }) {
  return (
    <div className="flex flex-col gap-0.5 border-b border-border py-3 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
      <div className="flex min-w-0 items-center gap-2 text-[14px]/5">{left}</div>
      {right !== undefined && (
        <div className="text-[12.5px]/4 text-muted-foreground sm:text-right">{right}</div>
      )}
    </div>
  );
}

export function EvidenceIcon({ evidence }: { evidence: Evidence }) {
  return evidence.assertedBy === "issuer" ? (
    <IconCircleCheckFilled size={15} className={cn("shrink-0", GREEN_TEXT)} aria-label="From the source" />
  ) : (
    <IconCircleDot size={15} className="shrink-0 text-muted-foreground/60" aria-label="Company says" />
  );
}

/** "jackson_wws · Dec 21, 2026 · View" */
export function EvidenceMeta({ evidence }: { evidence: Evidence }) {
  const href = safeHref(evidence.sourceUrl);
  const seen = formatSeen(evidence.seenAt);
  return (
    <>
      {[evidence.assertedBy === "company_says" ? "Company says" : evidence.source, seen]
        .filter(Boolean)
        .join(" · ")}
      {href && (
        <>
          {" · "}
          <a href={href} target="_blank" rel="noopener noreferrer" className="underline-offset-2 hover:underline">
            View
          </a>
        </>
      )}
    </>
  );
}

export function LocationRow({ location }: { location: CompanyLocation }) {
  const hours = hoursLine(location.hours);
  const tel = telHref(location.phone);
  // fes.directory sends lowercase kinds ("headquarters", "branch").
  const kind = location.kind.toLowerCase();
  const directions = location.address
    ? `https://maps.google.com/?q=${encodeURIComponent(location.address)}`
    : null;
  return (
    <div className="grid grid-cols-1 gap-1 border-b border-border py-3 sm:grid-cols-[1fr_auto] sm:gap-x-4">
      <div className="min-w-0">
        <div className="flex items-center gap-2 text-[14px]/5">
          <span className="truncate">{location.address ?? "Address not on file"}</span>
          {kind !== "branch" && (
            <span className="shrink-0 rounded-full bg-foreground/[0.05] px-1.5 text-[11px]/4 text-muted-foreground">
              {kind === "headquarters" ? "HQ" : location.kind}
            </span>
          )}
        </div>
        <div className={cn("text-[12.5px]/4", hours.tone === "open" ? GREEN_TEXT : "text-muted-foreground")}>
          {hours.text}
        </div>
      </div>
      <div className="flex items-center gap-3 text-[12.5px]/4">
        {tel && <a href={tel}>{location.phone}</a>}
        {directions && (
          <a href={directions} target="_blank" rel="noopener noreferrer" className="text-muted-foreground hover:text-foreground">
            Directions ↗
          </a>
        )}
      </div>
    </div>
  );
}

export function SourcesLine({ sources }: { sources: Evidence[] }) {
  if (sources.length === 0) return null;
  const latest = sources
    .map((source) => source.seenAt)
    .filter((seen): seen is string => Boolean(seen))
    .sort()
    .at(-1);
  const seen = latest ? formatSeen(latest) : null;
  return (
    <p className="text-[12px]/4 text-muted-foreground">
      From {sources.map((source) => source.label).join(", ")}
      {seen ? ` · Updated ${seen}` : ""}
    </p>
  );
}
