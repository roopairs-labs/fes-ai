"use client";

import { IconBuildingStore, IconChevronRight } from "@tabler/icons-react";
import { motion } from "motion/react";
import type { FesResultFor } from "@whirl/backend/convex/fes/schemas";

import { openCompanyPanel } from "@/lib/artifact-panel";
import { rise } from "@/lib/motion";
import { cn } from "@/lib/utils";
import { plural } from "./fes-format";
import { WELL } from "./fes-ui";

/* The inline face of a get_company result: one row that opens the full
   profile in the side panel with the data already loaded. */
export function CompanySummaryCard({
  result,
  animate,
}: {
  result: FesResultFor<"fes_company">;
  animate: boolean;
}) {
  const { company, locations, brands } = result.output;
  const meta = [
    company.types.join(", ") || null,
    company.place,
    locations.length ? plural(locations.length, "location") : "No locations on file",
    brands.length ? plural(brands.length, "brand") : "No brands on file",
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <motion.button
      type="button"
      {...(animate ? rise(0) : { initial: false })}
      onClick={() => openCompanyPanel(company.slug, result.output)}
      className={cn(
        WELL,
        "mb-2 flex w-full max-w-xl items-center gap-3 px-4 py-3.5 text-left transition-colors duration-150 hover:bg-accent",
      )}
    >
      <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-foreground/[0.05] text-muted-foreground">
        <IconBuildingStore size={16} />
      </span>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="text-[14.5px]/5 font-medium tracking-tight wrap-anywhere">{company.name}</span>
        <span className="text-[12.5px]/4 text-muted-foreground">{meta}</span>
      </span>
      <IconChevronRight size={16} className="shrink-0 text-muted-foreground" />
    </motion.button>
  );
}
