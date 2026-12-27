"use client";

import { useMemo } from "react";
import { motion } from "motion/react";
import type { FesResultFor } from "@whirl/backend/convex/fes/schemas";

import { openCompanyPanel } from "@/lib/artifact-panel";
import { rise } from "@/lib/motion";
import { cn } from "@/lib/utils";
import { compareCell } from "./compare-cells";
import { EMPTY_COMPARE } from "./empty-copy";
import { plural, sentenceCase, titleFromSlug } from "./fes-format";
import { PhoneLink, WELL } from "./fes-ui";
import { MapToggle, useMapOpen } from "./map/map-toggle";
import { mapViewFromCompare } from "./map/map-view";

/* compare_companies as a table: one row per field, one column per company.
   What the directory doesn't know stays muted so real differences stand out.
   Columns are equal whatever they hold. Scrolls sideways inside its card on a
   phone rather than squeezing four columns. The width grows with the columns,
   so a phone shows the edge of the next one. */
export function CompareTable({
  result,
  animate,
  mapId = "fes-map",
}: {
  result: FesResultFor<"fes_compare">;
  animate: boolean;
  mapId?: string;
}) {
  const view = useMemo(() => mapViewFromCompare(result, mapId), [result, mapId]);
  const mapOpen = useMapOpen(view?.id);
  const slugs = Array.isArray(result.input.slugs)
    ? result.input.slugs.filter((slug): slug is string => typeof slug === "string")
    : [];
  const columns =
    result.output.companies ?? slugs.map((slug) => ({ slug, name: titleFromSlug(slug) }));
  const width = Math.max(columns.length, ...result.output.rows.map((row) => row.values.length));

  return (
    <motion.section
      {...(animate ? rise(0) : { initial: false })}
      className="mb-2 flex w-full max-w-2xl flex-col gap-2"
    >
      {view && (
        <div className="flex items-center gap-2">
          <p className="min-w-0 flex-1 text-[12.5px]/4 text-muted-foreground">
            Side by side · {plural(view.companies.length, "company", "companies")}
          </p>
          <MapToggle view={view} open={mapOpen} label="Show on map" />
        </div>
      )}
      {result.output.rows.length === 0 ? (
        <p className="text-[13.5px]/5">{EMPTY_COMPARE}</p>
      ) : (
        <div className={cn(WELL, "w-full overflow-x-auto px-1 py-1")}>
          <table
            className="w-full table-fixed border-collapse text-left text-[13px]/5 wrap-anywhere"
            style={{ minWidth: `${(width + 1) * 8}rem` }}
          >
            <thead>
              <tr>
                <th className="w-32 px-3 py-2.5 align-bottom font-normal text-muted-foreground" scope="col">
                  Compared
                </th>
                {Array.from({ length: width }, (_, i) => {
                  const column = columns[i];
                  return (
                    <th key={column?.slug ?? i} scope="col" className="px-3 py-2.5 align-bottom font-medium">
                      {column ? (
                        <button
                          type="button"
                          className="text-left underline-offset-2 hover:underline"
                          onClick={() => openCompanyPanel(column.slug)}
                        >
                          {column.name}
                        </button>
                      ) : (
                        `Company ${i + 1}`
                      )}
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody>
              {result.output.rows.map((row) => (
                <tr key={row.field} className="border-t border-black/[0.06] dark:border-white/[0.06]">
                  <th scope="row" className="px-3 py-2.5 align-top font-normal text-muted-foreground">
                    {sentenceCase(row.field)}
                  </th>
                  {Array.from({ length: width }, (_, i) => {
                    const { text, known } = compareCell(row.field, row.values[i]);
                    return (
                      <td key={i} className={cn("px-3 py-2.5 align-top", !known && "text-muted-foreground")}>
                        {row.field === "phone" && known ? <PhoneLink phone={text} /> : text}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </motion.section>
  );
}
