"use client";

import { useState } from "react";
import { motion } from "motion/react";
import { IconClockHour4, IconExternalLink, IconPhoneFilled } from "@tabler/icons-react";
import type {
  LocatorListing,
  LocatorResult,
  LocatorSourceStatus,
} from "@whirl/backend/convex/fes/locatorTypes";

import { Button } from "@/components/ui/button";
import { rise } from "@/lib/motion";
import { cn } from "@/lib/utils";
import { formatMiles, plural, safeHref, telHref } from "./fes-format";
import { FesPill, WELL } from "./fes-ui";

const COLLAPSED_COUNT = 6;

/* Service Companies from public manufacturer locators and CFESA, shown with
   the same row look as FES Directory listings. They are not directory
   records, so there is no profile to open: the row links to the source page
   instead. The label says exactly who listed the company ("Listed by
   <manufacturer>" or "Per CFESA"), and coverage and hours read "not
   confirmed" because no locator publishes them. */
export function LocatorResults({
  result,
  animate,
}: {
  result: LocatorResult;
  animate: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  const { output } = result;
  const rows = output.results;
  const shown = expanded ? rows : rows.slice(0, COLLAPSED_COUNT);
  const heading = `${output.brand} near ${output.origin.label}`;

  return (
    <motion.section
      {...(animate ? rise(0) : { initial: false })}
      className="mb-2 flex w-full max-w-xl flex-col gap-2"
      aria-label={heading}
    >
      <p className="text-[12.5px]/4 text-muted-foreground">
        {heading} · {rows.length === 0 ? "no matches" : plural(rows.length, "Service Company", "Service Companies")}
        {" · "}from public locators, not FES Directory
      </p>

      {rows.length === 0 ? (
        <p className="text-[13.5px]/5">No Service Companies found in these locators.</p>
      ) : (
        shown.map((row) => <LocatorCard key={row.id} row={row} />)
      )}

      {rows.length > COLLAPSED_COUNT && (
        <button
          type="button"
          onClick={() => setExpanded((value) => !value)}
          className="self-start rounded-full px-2 py-1 text-[12.5px]/4 text-muted-foreground transition-colors duration-150 hover:text-foreground"
        >
          {expanded ? "Show fewer" : `Show all ${rows.length}`}
        </button>
      )}

      <ul className="flex flex-col gap-0.5 text-[12px]/4 text-muted-foreground">
        {sourceLines(output.sources).map((line) => (
          <li key={line}>{line}</li>
        ))}
        {output.notes.map((note) => (
          <li key={note}>{note}</li>
        ))}
      </ul>
    </motion.section>
  );
}

export function LocatorCard({ row }: { row: LocatorListing }) {
  const tel = telHref(row.phone);
  const source = safeHref(row.sourceUrl);
  const meta = [row.address, formatMiles(row.miles)].filter(Boolean).join(" · ");

  return (
    <article className={cn(WELL, "flex flex-col gap-2.5 px-4 py-3.5")}>
      <div className="flex min-w-0 flex-col gap-0.5">
        <h3 className="line-clamp-2 text-[14.5px]/5 font-medium tracking-tight" title={row.name}>
          {row.name}
        </h3>
        {meta && <p className="truncate text-[12.5px]/4 text-muted-foreground">{meta}</p>}
      </div>

      <div className="flex flex-wrap gap-1.5">
        <FesPill tone={row.labelKind === "listed_by" ? "green" : "muted"} title={row.sourceName}>
          {row.label}
        </FesPill>
        {row.detail && <FesPill>{row.detail}</FesPill>}
        <FesPill>{row.coverage}</FesPill>
      </div>

      <p className="flex items-center gap-1.5 text-[12.5px]/4 text-muted-foreground">
        <IconClockHour4 size={14} stroke={2} className="shrink-0" />
        <span className="truncate">{row.hours}</span>
      </p>

      <div className="flex flex-wrap items-center gap-2">
        {tel ? (
          <Button size="sm" className="rounded-full px-3" nativeButton={false} render={<a href={tel} />}>
            <IconPhoneFilled />
            Call {row.phone}
          </Button>
        ) : (
          <span className="text-[12.5px]/4 text-muted-foreground">No phone on file</span>
        )}
        {source && (
          <Button
            size="sm"
            variant="ghost"
            className="rounded-full px-3"
            nativeButton={false}
            render={<a href={source} target="_blank" rel="noopener noreferrer" />}
          >
            <IconExternalLink />
            View source
          </Button>
        )}
      </div>
    </article>
  );
}

/** One line per outcome group, so a person can see what was checked, what is off and what failed. */
export function sourceLines(sources: LocatorSourceStatus[]): string[] {
  const checked = sources.filter((s) => s.status === "ok").map((s) => `${s.name} (${s.count})`);
  const off = sources.filter((s) => s.status === "disabled").map((s) => s.name);
  const failed = sources.filter((s) => s.status === "error").map((s) => s.name);
  return [
    checked.length > 0 ? `Checked: ${checked.join(", ")}.` : null,
    off.length > 0 ? `Off pending a terms check: ${off.join(", ")}.` : null,
    failed.length > 0 ? `Couldn't reach: ${failed.join(", ")}.` : null,
  ].filter((line): line is string => line !== null);
}
