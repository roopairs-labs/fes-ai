"use client";

import {
  IconBuildingStore,
  IconClockHour4,
  IconPhoneFilled,
} from "@tabler/icons-react";
import type { CompanyCard } from "@whirl/backend/convex/fes/schemas";

import { Button } from "@/components/ui/button";
import { openCompanyPanel } from "@/lib/artifact-panel";
import { cn } from "@/lib/utils";
import { CoveragePill } from "./coverage-pill";
import { evidenceText, formatMiles, hoursLine, telHref } from "./fes-format";
import { FesPill, GREEN_TEXT, WELL } from "./fes-ui";

/* One company from a FES search: who they are, why they showed up (Listed by,
   memberships, brand evidence), whether they cover the place asked about,
   hours as published, and the two things a person does next: call, or open
   the profile. */
export function ListingCard({ card }: { card: CompanyCard }) {
  const tel = telHref(card.phone);
  const hours = hoursLine(card.hours);
  const meta = [card.types.join(", "), card.place, formatMiles(card.miles)]
    .filter(Boolean)
    .join(" · ");
  const claims = (card.evidence ?? []).filter(
    (evidence) => !card.listedBy.some((brand) => evidence.label === `Listed by ${brand}`),
  );

  return (
    <article className={cn(WELL, "flex flex-col gap-2.5 px-4 py-3.5")}>
      <div className="flex min-w-0 flex-col gap-0.5">
        <h3 className="line-clamp-2 text-[14.5px]/5 font-medium tracking-tight" title={card.name}>
          {card.name}
        </h3>
        {meta && <p className="truncate text-[12.5px]/4 text-muted-foreground">{meta}</p>}
      </div>

      {(card.listedBy.length > 0 || card.cfesa || claims.length > 0 || card.coverage) && (
        <div className="flex flex-wrap gap-1.5">
          {card.listedBy.map((brand) => (
            <FesPill key={brand} tone="green">
              Listed by {brand}
            </FesPill>
          ))}
          {card.cfesa && <FesPill>CFESA member</FesPill>}
          {claims.map((evidence, i) => (
            <FesPill key={`${evidence.label}-${i}`} tone={evidence.assertedBy === "issuer" ? "green" : "muted"}>
              {evidenceText(evidence)}
            </FesPill>
          ))}
          {card.coverage && <CoveragePill coverage={card.coverage} />}
        </div>
      )}

      <p
        className={cn(
          "flex items-center gap-1.5 text-[12.5px]/4",
          hours.tone === "open" ? GREEN_TEXT : "text-muted-foreground",
        )}
      >
        <IconClockHour4 size={14} stroke={2} className="shrink-0" />
        <span className="truncate">{hours.text}</span>
      </p>

      <div className="flex flex-wrap items-center gap-2">
        {tel ? (
          <Button size="sm" className="rounded-full px-3" nativeButton={false} render={<a href={tel} />}>
            <IconPhoneFilled />
            Call {card.phone}
          </Button>
        ) : (
          <span className="text-[12.5px]/4 text-muted-foreground">No phone on file</span>
        )}
        <Button
          size="sm"
          variant="ghost"
          className="rounded-full px-3"
          onClick={() => openCompanyPanel(card.slug)}
        >
          <IconBuildingStore />
          Open profile
        </Button>
      </div>
    </article>
  );
}
