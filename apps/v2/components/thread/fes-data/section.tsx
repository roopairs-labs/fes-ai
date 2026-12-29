"use client";

import { useState } from "react";
import type { FesDataRow, FesDataSection } from "@whirl/backend/convex/fesData/sheet/types";

import { cn } from "@/lib/utils";
import { WELL } from "../fes/fes-ui";
import { Answer } from "./answer";
import { ExternalLink } from "./source-line";

const ROWS_SHOWN = 6;

/** A question is never folded away. */
const stays = (row: FesDataRow, index: number) => index < ROWS_SHOWN || row.answer.certainty === "depends_on";

export function Section({ section }: { section: FesDataSection }) {
  const [open, setOpen] = useState(false);
  const shown = open ? section.rows : section.rows.filter(stays);
  const folds = section.rows.some((row, index) => !stays(row, index));

  return (
    <div className={cn(WELL, "flex flex-col gap-3 px-4 py-3.5")}>
      {section.title && <p className="text-[13px]/5 font-medium break-words">{section.title}</p>}
      <dl className="flex flex-col gap-3">
        {shown.map((row, index) => (
          <div key={index} className="flex flex-col gap-0.5">
            <dt className="text-[12px]/4 break-words text-muted-foreground">{row.label}</dt>
            <dd>
              <Answer answer={row.answer} quoted={row.quoted} />
            </dd>
          </div>
        ))}
      </dl>
      {folds && (
        <button
          type="button"
          onClick={() => setOpen(!open)}
          aria-expanded={open}
          className="self-start rounded-full py-1 text-[12.5px]/4 text-muted-foreground transition-colors duration-150 hover:text-foreground"
        >
          {open ? "Show fewer" : `Show all ${section.rows.length}`}
        </button>
      )}
      {section.link && (
        <p className="text-[12.5px]/4 text-muted-foreground">
          <ExternalLink url={section.link.url}>{section.link.label}</ExternalLink>
        </p>
      )}
    </div>
  );
}
