// @ts-expect-error Bun provides this module to its test runner; the Next app
// intentionally does not include Bun's ambient types in its client tsconfig.
import { describe, expect, test } from "bun:test";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { Evidence } from "@whirl/backend/convex/fes/schemas";

import { FES_PROFILE_FIXTURE } from "@/test/fixtures/fes";
import { EvidenceMeta } from "./fes/company-rows";
import { CompanyTab } from "./fes/company-tab-sections";
import { PhaseSources } from "./phase-sources";

/* A search, a page or the directory says where something was found. Its link
   opens a web page, whatever address came with it. */

const PAGE = "https://shop.example.com/parts";
const NOT_PAGES = ["javascript:alert(1)", "data:text/html,hello", "file:///etc/hosts", "vscode://file/etc/hosts"];

const EVIDENCE: Evidence = { label: "Company says", assertedBy: "company_says", source: "company_site", sourceUrl: null, seenAt: "2026-12-21" };

const PLACES: [string, (address: string) => ReactNode][] = [
  ["the sources of a search", (url) => <PhaseSources sources={[{ url, title: "Parts" }]} />],
  ["the source of a fact about a company", (sourceUrl) => <EvidenceMeta evidence={{ ...EVIDENCE, sourceUrl }} />],
  [
    "a company's website",
    (websiteUrl) => <CompanyTab profile={{ ...FES_PROFILE_FIXTURE, company: { ...FES_PROFILE_FIXTURE.company, websiteUrl } }} onNavigate={() => {}} />,
  ],
];

const links = (node: ReactNode) => [...renderToStaticMarkup(<>{node}</>).matchAll(/ href="([^"]*)"/g)].map(([, href]) => href);

describe("only a web address is a link in", () => {
  for (const [place, draw] of PLACES) {
    test(place, () => {
      expect(links(draw(PAGE))).toContain(PAGE);
      for (const address of NOT_PAGES) expect(links(draw(address))).not.toContain(address);
    });
  }
});
