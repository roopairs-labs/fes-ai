"use client";

import { motion } from "motion/react";
import type { BrandCompany, FesResultFor } from "@whirl/backend/convex/fes/schemas";

import { openCompanyPanel } from "@/lib/artifact-panel";
import { rise } from "@/lib/motion";
import { cn } from "@/lib/utils";
import { EMPTY_BRANDS, MORE_BRANDS } from "./empty-copy";
import { plural } from "./fes-format";
import { Notes, SectionHead, WELL } from "./fes-ui";

type BrandsResult = FesResultFor<"fes_brands">;
type BrandPageResult = Extract<BrandsResult, { tool: "get_brand" }>;

/** Null when the brand is its own company: "Hobart, owned by Hobart" says nothing. */
function ownerLine(brand: string, owner: string | null | undefined): string | null {
  if (!owner) return "Owner not on file";
  return owner === brand ? null : `Owned by ${owner}`;
}

/* list_brands as brand tiles; get_brand as one brand's page: who the brand
   lists, who says they service it, reps by region, parts and dealers. */
export function BrandResults({
  result,
  animate,
}: {
  result: BrandsResult;
  animate: boolean;
}) {
  return (
    <motion.section
      {...(animate ? rise(0) : { initial: false })}
      className="mb-2 flex w-full max-w-xl flex-col gap-2"
    >
      {result.tool === "list_brands" ? (
        <>
          <BrandTiles brands={result.output.brands} />
          <Notes notes={result.output.hasMore ? [MORE_BRANDS] : []} />
        </>
      ) : (
        <>
          <BrandPage output={result.output} />
          <Notes notes={pageNotes(result)} />
        </>
      )}
    </motion.section>
  );
}

function BrandTiles({
  brands,
}: {
  brands: Extract<BrandsResult, { tool: "list_brands" }>["output"]["brands"];
}) {
  if (brands.length === 0) {
    return <p className="text-[13.5px]/5">{EMPTY_BRANDS}</p>;
  }
  return (
    <>
      <p className="text-[12.5px]/4 text-muted-foreground">{plural(brands.length, "brand")}</p>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
        {brands.map((brand) => {
          const linked = Object.values(brand.counts).reduce((sum, n) => sum + n, 0);
          const owner = ownerLine(brand.name, brand.owner);
          return (
            <div key={brand.slug} className={cn(WELL, "flex min-w-0 flex-col gap-0.5 px-3.5 py-3 wrap-anywhere")}>
              <span className="text-[14px]/5 font-medium">{brand.name}</span>
              {owner && <span className="text-[12px]/4 text-muted-foreground">{owner}</span>}
              <span className="text-[12px]/4 text-muted-foreground">
                {linked ? plural(linked, "linked company", "linked companies") : "No companies on file"}
              </span>
            </div>
          );
        })}
      </div>
    </>
  );
}

/** Why nobody is on the brand's own list, in the directory's words. It goes where the list would be. */
function whyNoList({ brand, servicers, notes }: BrandPageResult["output"]): string | undefined {
  if (servicers.listedBy.length > 0) return undefined;
  return notes.find((note) => note.includes(`Listed by ${brand.name}`));
}

/** What the page leaves out: other states when one was asked for, then what the directory says. */
function pageNotes({ input, output }: BrandPageResult): string[] {
  const oneState =
    typeof input.state === "string" ? [`Showing results for ${input.state.toUpperCase()} only.`] : [];
  return [...oneState, ...output.notes.filter((note) => note !== whyNoList(output))];
}

function BrandPage({ output }: { output: BrandPageResult["output"] }) {
  const about = [
    ownerLine(output.brand.name, output.owner?.name),
    output.aliases.length ? `Also ${output.aliases.join(", ")}` : null,
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <div className={cn(WELL, "flex flex-col gap-4 px-4 py-3.5")}>
      <div>
        <h3 className="text-[15px]/5 font-medium tracking-tight">{output.brand.name}</h3>
        {about && <p className="text-[12.5px]/4 text-muted-foreground">{about}</p>}
      </div>
      <CompanyList
        title={`Listed by ${output.brand.name}`}
        companies={output.servicers.listedBy}
        none={whyNoList(output)}
      />
      <CompanyList title="Company says it services" companies={output.servicers.companySays} />
      {output.repsByRegion.length > 0 ? (
        output.repsByRegion.map((region) => (
          <CompanyList key={region.region} title={`Reps · ${region.region}`} companies={region.companies} />
        ))
      ) : (
        <CompanyList title="Reps" companies={[]} />
      )}
      <CompanyList title="Parts" companies={output.partsSources} />
      <CompanyList title="Dealers" companies={output.dealers} />
    </div>
  );
}

function CompanyList({
  title,
  companies,
  none = "None on file",
}: {
  title: string;
  companies: BrandCompany[];
  none?: string;
}) {
  return (
    <div>
      <SectionHead title={title} count={companies.length} />
      {companies.length === 0 ? (
        <p className="text-[12.5px]/4 text-muted-foreground">{none}</p>
      ) : (
        <ul className="flex flex-wrap gap-x-3 gap-y-1">
          {companies.map((company) => (
            <li key={company.slug} className="min-w-0">
              <button
                type="button"
                onClick={() => openCompanyPanel(company.slug)}
                className="text-left text-[13px]/5 underline-offset-2 wrap-anywhere hover:underline"
              >
                {company.name}
                {company.place && <span className="text-muted-foreground"> · {company.place}</span>}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
