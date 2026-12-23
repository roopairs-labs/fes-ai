"use client";

import { useState } from "react";
import { motion } from "motion/react";
import type { CompanyCard, FesResultFor } from "@whirl/backend/convex/fes/schemas";

import { rise } from "@/lib/motion";
import { EMPTY_LISTINGS } from "./empty-copy";
import { plural } from "./fes-format";
import { ListingCard } from "./listing-card";

const COLLAPSED_COUNT = 6;

type ListingsResult = FesResultFor<"fes_listings">;

/* Listing cards for search_companies, nearby and find_by_brand. A short head
   line says what was searched; server notes (filters the data couldn't
   answer) sit under the list instead of silently dropping results. */
export function ListingResults({
  result,
  animate,
}: {
  result: ListingsResult;
  animate: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  const { cards, heading, notes, hasMore } = describe(result);
  const shown = expanded ? cards : cards.slice(0, COLLAPSED_COUNT);

  return (
    <motion.section
      {...(animate ? rise(0) : { initial: false })}
      className="mb-2 flex w-full max-w-xl flex-col gap-2"
      aria-label={heading}
    >
      <p className="text-[12.5px]/4 text-muted-foreground">
        {heading} · {cards.length === 0 ? "no matches" : plural(cards.length, "company", "companies")}
      </p>

      {cards.length === 0 ? (
        <p className="text-[13.5px]/5">{EMPTY_LISTINGS}</p>
      ) : (
        shown.map((card) => <ListingCard key={card.slug} card={card} />)
      )}

      {cards.length > COLLAPSED_COUNT && (
        <button
          type="button"
          onClick={() => setExpanded((value) => !value)}
          className="self-start rounded-full px-2 py-1 text-[12.5px]/4 text-muted-foreground transition-colors duration-150 hover:text-foreground"
        >
          {expanded ? "Show fewer" : `Show all ${cards.length}`}
        </button>
      )}

      {(notes.length > 0 || hasMore) && (
        <ul className="flex flex-col gap-0.5 text-[12px]/4 text-muted-foreground">
          {notes.map((note) => (
            <li key={note}>{note}</li>
          ))}
          {hasMore && <li>More companies match. Ask to narrow it down.</li>}
        </ul>
      )}
    </motion.section>
  );
}

function describe(result: ListingsResult): {
  cards: CompanyCard[];
  heading: string;
  notes: string[];
  hasMore: boolean;
} {
  switch (result.tool) {
    case "nearby":
      return {
        cards: result.output.results,
        heading: `Near ${result.output.origin.label}`,
        notes: result.output.notes,
        hasMore: false,
      };
    case "find_by_brand":
      return {
        cards: result.output.results,
        heading: result.output.brand.name,
        notes: result.output.notes,
        hasMore: false,
      };
    case "search_companies": {
      const query = typeof result.input.query === "string" ? result.input.query : null;
      return {
        cards: result.output.results,
        heading: query ? `“${query}”` : "FES Directory",
        notes: result.output.notes,
        hasMore: result.output.hasMore,
      };
    }
  }
}
