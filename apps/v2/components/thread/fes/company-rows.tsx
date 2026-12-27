import type { ReactNode } from "react";
import { IconCircleCheckFilled, IconCircleDot } from "@tabler/icons-react";
import type { CompanyLocation, Evidence } from "@whirl/backend/convex/fes/schemas";

import { cn } from "@/lib/utils";
import {
  formatSeen,
  hoursLine,
  safeHref,
  SOURCE_NOT_ON_FILE,
  sourceName,
  titleFromSlug,
  uniqueSources,
} from "./fes-format";
import { GREEN_TEXT, PhoneLink, TAP_AREA } from "./fes-ui";

/* Row pieces for the profile panel, after the prototype's hairline rows
   (.crow, location rows and credential rows in fes-prototype/app.js). */

export function Rows({ children }: { children: ReactNode }) {
  return <div className="flex flex-col border-t border-border">{children}</div>;
}

/** Both sides share a line when they fit. The side panel is narrow on a wide
 *  screen, so the right side drops below before it squeezes the left. */
export function Row({ left, right }: { left: ReactNode; right?: ReactNode }) {
  return (
    <div className="flex flex-col gap-0.5 border-b border-border py-3 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between sm:gap-x-4">
      <div className="flex min-w-0 items-center gap-2 text-[14px]/5">{left}</div>
      {right !== undefined && <div className="min-w-0 text-[12.5px]/4 text-muted-foreground">{right}</div>}
    </div>
  );
}

/** Sits beside the first line when the row wraps. */
export function EvidenceIcon({ evidence }: { evidence: Evidence }) {
  const place = "mt-[2.5px] shrink-0 self-start";
  return evidence.assertedBy === "issuer" ? (
    <IconCircleCheckFilled size={15} className={cn(place, GREEN_TEXT)} aria-label="From the source" />
  ) : (
    <IconCircleDot
      size={15}
      className={cn(place, "text-muted-foreground/60")}
      aria-label={evidence.assertedBy === "company_says" ? "Company says" : "Other source"}
    />
  );
}

/** "CFESA member directory · Dec 21, 2026 · View". A row that already names
 *  the source drops the name. */
export function EvidenceMeta({ evidence, named = true }: { evidence: Evidence; named?: boolean }) {
  const href = safeHref(evidence.sourceUrl);
  const name = evidence.source ? sourceName(evidence.source) : SOURCE_NOT_ON_FILE;
  const text = [named ? name : null, formatSeen(evidence.seenAt)].filter(Boolean).join(" · ");
  return (
    <>
      {text}
      {href && (
        <>
          {text && " · "}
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
  // fes.directory sends lowercase kinds ("headquarters", "branch").
  const kind = location.kind.toLowerCase();
  const directions = location.address
    ? `https://maps.google.com/?q=${encodeURIComponent(location.address)}`
    : null;
  return (
    <div className="flex flex-col gap-1 border-b border-border py-3 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between sm:gap-x-4">
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-x-2 text-[14px]/5">
          <span>{location.address ?? "Address not on file"}</span>
          {kind !== "branch" && (
            <span className="rounded-full bg-foreground/[0.05] px-1.5 text-[11px]/4 text-muted-foreground">
              {kind === "headquarters" ? "HQ" : titleFromSlug(kind)}
            </span>
          )}
        </div>
        <div className="text-[12.5px]/4 text-muted-foreground">
          {hours}
        </div>
      </div>
      <div className="flex items-center gap-3 text-[12.5px]/4">
        {location.phone && <PhoneLink phone={location.phone} />}
        {directions && (
          <a href={directions} target="_blank" rel="noopener noreferrer" className={cn(TAP_AREA, "text-muted-foreground hover:text-foreground")}>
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
      From {uniqueSources(sources).map((source) => source.name).join(", ")}
      {seen ? ` · Updated ${seen}` : ""}
    </p>
  );
}
