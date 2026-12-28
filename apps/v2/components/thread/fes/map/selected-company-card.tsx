"use client";

import { useEffect, useRef } from "react";
import { motion } from "motion/react";
import { IconBuildingStore, IconExternalLink, IconPhoneFilled, IconX } from "@tabler/icons-react";

import { Button } from "@/components/ui/button";
import { openCompanyPanel } from "@/lib/artifact-panel";
import { cachedCompanyProfile } from "@/lib/fes-locations";
import { EASE_OUT } from "@/lib/motion";
import { formatMiles, formatPhone, telHref } from "../fes-format";
import type { FesMapView, MapCompany } from "./map-view";

/* The highlighted Service Company, floating over the bottom of the map:
   who it is, and the two next steps (call, or open the full profile). A
   public locator row has no profile, so it shows its label and source. */
export function SelectedCompanyCard({
  company,
  index,
  mapped,
  view,
  takesFocus = false,
  onDismiss,
}: {
  company: MapCompany;
  index: number;
  mapped: boolean;
  view: FesMapView;
  /** Picked in this panel, so the focus moves on to the card. */
  takesFocus?: boolean;
  onDismiss: () => void;
}) {
  const cardRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (takesFocus) cardRef.current?.focus({ preventScroll: true });
  }, [takesFocus]);

  const tel = telHref(company.phone);
  const number = company.phone && formatPhone(company.phone);
  const meta = [company.place, formatMiles(company.miles), mapped ? null : "Location not mapped"]
    .filter(Boolean)
    .join(" · ");

  return (
    <motion.div
      ref={cardRef}
      role="group"
      aria-label={`${index}. ${company.name}`}
      tabIndex={-1}
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.18, ease: EASE_OUT }}
      className="absolute inset-x-3 bottom-8 z-10 flex flex-col gap-2.5 rounded-2xl bg-surface/95 px-3.5 py-3 shadow-[0_0_0_1px_var(--border),0_8px_24px_rgb(0_0_0/0.12)] outline-none backdrop-blur-sm focus-visible:ring-2 focus-visible:ring-ring"
    >
      <div className="flex items-start gap-2.5">
        <span className="mt-px flex size-5 shrink-0 items-center justify-center rounded-full bg-foreground text-[11px]/none font-semibold text-surface tabular-nums">
          {index}
        </span>
        <div className="min-w-0 flex-1">
          <p className="line-clamp-2 text-[14px]/5 font-medium tracking-tight" title={company.name}>
            {company.name}
          </p>
          {meta && <p className="truncate text-[12.5px]/4 text-muted-foreground">{meta}</p>}
        </div>
        <button
          type="button"
          onClick={onDismiss}
          aria-label="Clear selection"
          className="-mr-1 -mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors duration-150 hover:bg-foreground/[0.06] hover:text-foreground"
        >
          <IconX size={15} />
        </button>
      </div>
      <div className="flex flex-wrap items-center gap-2 pl-7.5">
        {tel ? (
          <Button
            size="sm"
            className="rounded-full px-3"
            nativeButton={false}
            aria-label={`Call ${number}`}
            title={`Call ${number}`}
            render={<a href={tel} />}
          >
            <IconPhoneFilled />
            Call
          </Button>
        ) : (
          number && <span className="text-[12px]/4 text-muted-foreground">{number}</span>
        )}
        {company.external ? (
          <>
            <span className="text-[12px]/4 text-muted-foreground">{company.external.label}</span>
            {company.external.sourceUrl && (
              <Button
                size="sm"
                variant="ghost"
                className="rounded-full px-3"
                nativeButton={false}
                render={<a href={company.external.sourceUrl} target="_blank" rel="noopener noreferrer" />}
              >
                <IconExternalLink />
                View source
              </Button>
            )}
          </>
        ) : (
          <Button
            size="sm"
            variant="ghost"
            className="rounded-full px-3"
            aria-label={`Open profile for ${company.name}`}
            onClick={() => openCompanyPanel(company.slug, cachedCompanyProfile(company.slug), view)}
          >
            <IconBuildingStore />
            Open profile
          </Button>
        )}
      </div>
    </motion.div>
  );
}
