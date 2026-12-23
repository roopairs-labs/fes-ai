"use client";

import { IconCircleCheckFilled, IconMapPin, IconMapPinOff } from "@tabler/icons-react";
import { useMemo } from "react";
import { motion } from "motion/react";
import type { FesResultFor } from "@whirl/backend/convex/fes/schemas";

import { openCompanyPanel } from "@/lib/artifact-panel";
import { rise } from "@/lib/motion";
import { cn } from "@/lib/utils";
import { COVERAGE_COPY, evidenceText, formatMiles, titleFromSlug } from "./fes-format";
import { GREEN_TEXT, WELL } from "./fes-ui";
import { MapToggle, useMapOpen } from "./map/map-toggle";
import { mapViewFromCoverage } from "./map/map-view";

/* "Do they cover 94539?" answered in one card: the state in plain words, the
   reason the directory gives, the nearest branch, and who said so. */
export function CoverageCheck({
  result,
  animate,
  mapId = "fes-map",
}: {
  result: FesResultFor<"fes_coverage">;
  animate: boolean;
  mapId?: string;
}) {
  const view = useMemo(() => mapViewFromCoverage(result, mapId), [result, mapId]);
  const mapOpen = useMapOpen(view?.id);
  const { coverage, nearestBranch, company } = result.output;
  const slug = typeof result.input.slug === "string" ? result.input.slug : company?.slug ?? "";
  const name = company?.name ?? titleFromSlug(slug);
  const where =
    typeof result.input.zip === "string"
      ? result.input.zip
      : typeof result.input.place === "string"
        ? result.input.place
        : "this area";
  const Icon =
    coverage.state === "covered"
      ? IconCircleCheckFilled
      : coverage.state === "not_listed"
        ? IconMapPinOff
        : IconMapPin;
  const branchMiles = nearestBranch ? formatMiles(nearestBranch.miles) : null;

  return (
    <motion.section
      {...(animate ? rise(0) : { initial: false })}
      className={cn(WELL, "mb-2 flex w-full max-w-xl flex-col gap-2 px-4 py-3.5")}
    >
      <div className="flex items-center gap-2">
        <p className="min-w-0 flex-1 truncate text-[12.5px]/4 text-muted-foreground">
          Coverage check · {where}
        </p>
        {view && <MapToggle view={view} open={mapOpen} label="Show on map" />}
      </div>
      <div className="flex items-start gap-2">
        <Icon
          size={18}
          className={cn(
            "mt-0.5 shrink-0",
            coverage.state === "covered" ? GREEN_TEXT : "text-muted-foreground",
          )}
        />
        <div className="min-w-0">
          <p className="text-[14.5px]/5 font-medium">
            <button
              type="button"
              className="text-left underline-offset-2 hover:underline"
              onClick={() => slug && openCompanyPanel(slug)}
            >
              {name}
            </button>
            <span className="font-normal text-muted-foreground"> · </span>
            <span className={coverage.state === "covered" ? GREEN_TEXT : undefined}>
              {COVERAGE_COPY[coverage.state]}
            </span>
          </p>
          {coverage.state !== "unknown" && (
            <p className="text-[13px]/5 text-muted-foreground">{coverage.reason}</p>
          )}
          {coverage.state === "unknown" && (
            <p className="text-[13px]/5 text-muted-foreground">
              They haven’t published a service area yet. Call to ask.
            </p>
          )}
        </div>
      </div>
      <p className="text-[12.5px]/4 text-muted-foreground">
        {nearestBranch
          ? `Nearest branch: ${nearestBranch.label}${branchMiles ? `, about ${branchMiles}` : ""}`
          : "No branch distance on file"}
        {coverage.evidence ? ` · ${evidenceText(coverage.evidence)}` : ""}
      </p>
    </motion.section>
  );
}
