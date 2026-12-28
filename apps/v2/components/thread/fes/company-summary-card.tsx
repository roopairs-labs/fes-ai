"use client";

import { IconBuildingStore, IconChevronRight } from "@tabler/icons-react";
import { motion } from "motion/react";
import type { FesResultFor } from "@whirl/backend/convex/fes/schemas";

import { profileCompany } from "@/components/requests/request-prefill";
import { RequestServiceButton } from "@/components/requests/request-service-button";
import { openCompanyPanel } from "@/lib/artifact-panel";
import { rise } from "@/lib/motion";
import { cn } from "@/lib/utils";
import { plural } from "./fes-format";
import { WELL } from "./fes-ui";

/* The inline face of a get_company result: one row that opens the full
   profile in the side panel with the data already loaded. The name is the
   button, stretched over the row, and Request service sits on top of it. In a
   narrow space that one drops under the company, and on a phone or a touch
   screen it shows its name too, like the actions in the results list. */
export function CompanySummaryCard({
  result,
  animate,
  savedPhase,
}: {
  result: FesResultFor<"fes_company">;
  animate: boolean;
  savedPhase?: string;
}) {
  const { company, locations, brands } = result.output;
  const serviceCompany = profileCompany(result.output);
  const meta = [
    company.types.join(", ") || null,
    company.place,
    locations.length ? plural(locations.length, "location") : "No locations on file",
    brands.length ? plural(brands.length, "brand") : "No brands on file",
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <motion.div
      {...(animate ? rise(0) : { initial: false })}
      className={cn(
        WELL,
        "@container relative mb-2 flex w-full max-w-xl flex-wrap items-center gap-x-3 px-4 py-3.5 transition-colors duration-150 hover:bg-accent",
      )}
    >
      <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-foreground/[0.05] text-muted-foreground">
        <IconBuildingStore size={16} />
      </span>
      <span className="flex min-w-0 flex-1 flex-col">
        <button
          type="button"
          onClick={() => openCompanyPanel(company.slug, result.output, undefined, savedPhase)}
          className="text-left text-[14.5px]/5 font-medium tracking-tight wrap-anywhere outline-none after:absolute after:inset-0 after:rounded-2xl focus-visible:after:ring-2 focus-visible:after:ring-ring"
        >
          {company.name}
        </button>
        <span className="text-[12.5px]/4 text-muted-foreground">{meta}</span>
      </span>
      {serviceCompany && (
        <span
          className={cn(
            "relative -my-1 empty:hidden",
            "@max-3xs:order-last @max-3xs:mt-1 @max-3xs:basis-full @max-3xs:pl-9",
            "max-md:order-last max-md:mt-1 max-md:basis-full max-md:pl-9 max-md:[&_.sr-only]:not-sr-only",
            "coarse:order-last coarse:mt-1 coarse:basis-full coarse:pl-9 coarse:[&_.sr-only]:not-sr-only",
          )}
        >
          <RequestServiceButton company={serviceCompany} savedPhase={savedPhase} companyId={company.slug} />
        </span>
      )}
      <IconChevronRight size={16} className="shrink-0 text-muted-foreground" />
    </motion.div>
  );
}
