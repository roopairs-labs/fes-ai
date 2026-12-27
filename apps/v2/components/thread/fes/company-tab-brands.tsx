"use client";

import { useState } from "react";

import { cn } from "@/lib/utils";
import { EvidenceIcon, EvidenceMeta, Row, Rows } from "./company-rows";
import type { CompanyProfile, CompanyTabProps } from "./company-tabs";
import { evidenceText, isManufacturerListing } from "./fes-format";
import { SectionHead } from "./fes-ui";

type BrandLink = CompanyProfile["brands"][number];
type Filter = "all" | "listed" | "says" | "other";

const FILTERS: [Filter, string][] = [
  ["all", "All"],
  ["listed", "On manufacturer's locator"],
  ["says", "Company says"],
  ["other", "Other sources"],
];

function matches(link: BrandLink, filter: Filter): boolean {
  if (filter === "all") return true;
  if (isManufacturerListing(link)) return filter === "listed";
  return filter === (link.evidence.assertedBy === "company_says" ? "says" : "other");
}

/* Brands and services: every brand link with who asserted it. Filter chips
   split the manufacturer's own listings from what the company says and from
   everyone else, such as a MAFSI rep list. */
export function BrandsTab({ profile }: CompanyTabProps) {
  const [filter, setFilter] = useState<Filter>("all");
  const [query, setQuery] = useState("");
  const pool = profile.brands.filter((link) => matches(link, filter));
  const needle = query.trim().toLowerCase();
  const shown = needle ? pool.filter((b) => b.brand.toLowerCase().includes(needle)) : pool;

  if (profile.brands.length === 0) {
    return <p className="text-[14px]/5 text-muted-foreground">No brands on file.</p>;
  }

  const chips = FILTERS.map(([id, label]) => ({
    id,
    label,
    count: profile.brands.filter((link) => matches(link, id)).length,
  })).filter((chip) => chip.count > 0);

  return (
    <section>
      <SectionHead title="Brands" count={profile.brands.length} />
      <div className="mb-3 flex flex-wrap items-center gap-2">
        {chips.map(({ id, label, count }) => (
          <button
            key={id}
            type="button"
            onClick={() => setFilter(id)}
            className={cn(
              "rounded-full px-3 py-1 text-[12.5px]/4 transition-colors duration-150",
              filter === id
                ? "bg-foreground text-background"
                : "bg-foreground/[0.05] text-muted-foreground hover:text-foreground",
            )}
          >
            {label} <span className="opacity-60">{count}</span>
          </button>
        ))}
        <input
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Find a brand"
          aria-label="Find a brand"
          className="h-7 min-w-36 flex-1 rounded-full bg-foreground/[0.04] px-3 text-[13px] outline-none placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring/40 sm:max-w-48"
        />
      </div>
      {shown.length === 0 ? (
        <p className="py-3 text-[13px]/5 text-muted-foreground">
          No brands match “{query}”.{" "}
          <button type="button" className="underline underline-offset-2" onClick={() => setQuery("")}>
            Clear
          </button>
        </p>
      ) : (
        <Rows>
          {shown.map((link, i) => (
            <Row
              key={`${link.brand}-${link.relation}-${i}`}
              left={
                <>
                  <EvidenceIcon evidence={link.evidence} />
                  <span className="flex min-w-0 flex-wrap items-center gap-x-2">
                    <span>{link.brand}</span>
                    <span className="text-[12.5px] text-muted-foreground">{evidenceText(link.evidence)}</span>
                  </span>
                </>
              }
              right={<EvidenceMeta evidence={link.evidence} />}
            />
          ))}
        </Rows>
      )}
    </section>
  );
}
