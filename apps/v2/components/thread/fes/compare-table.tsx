"use client";

import { motion } from "motion/react";
import type { FesResultFor } from "@whirl/backend/convex/fes/schemas";

import { openCompanyPanel } from "@/lib/artifact-panel";
import { rise } from "@/lib/motion";
import { cn } from "@/lib/utils";
import { NOT_ON_FILE, sentenceCase, titleFromSlug } from "./fes-format";
import { WELL } from "./fes-ui";

/* compare_companies as a table: one row per field, one column per company.
   "Not on file" stays muted so real differences stand out. Scrolls sideways
   inside its card on a phone rather than squeezing four columns. */
export function CompareTable({
  result,
  animate,
}: {
  result: FesResultFor<"fes_compare">;
  animate: boolean;
}) {
  const slugs = Array.isArray(result.input.slugs)
    ? result.input.slugs.filter((slug): slug is string => typeof slug === "string")
    : [];
  const columns =
    result.output.companies ?? slugs.map((slug) => ({ slug, name: titleFromSlug(slug) }));
  const width = Math.max(columns.length, ...result.output.rows.map((row) => row.values.length));

  return (
    <motion.section
      {...(animate ? rise(0) : { initial: false })}
      className={cn(WELL, "mb-2 w-full max-w-2xl overflow-x-auto px-1 py-1")}
    >
      <table className="w-full min-w-[32rem] border-collapse text-left text-[13px]/5">
        <thead>
          <tr>
            <th className="w-32 px-3 py-2.5 font-normal text-muted-foreground" scope="col">
              Compared
            </th>
            {Array.from({ length: width }, (_, i) => {
              const column = columns[i];
              return (
                <th key={column?.slug ?? i} scope="col" className="px-3 py-2.5 align-bottom font-medium">
                  {column ? (
                    <button
                      type="button"
                      className="line-clamp-2 text-left underline-offset-2 hover:underline"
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
                const value = row.values[i] ?? NOT_ON_FILE;
                return (
                  <td
                    key={i}
                    className={cn(
                      "px-3 py-2.5 align-top",
                      value === NOT_ON_FILE && "text-muted-foreground",
                    )}
                  >
                    {value}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </motion.section>
  );
}
