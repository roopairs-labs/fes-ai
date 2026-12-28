import type { ComponentType } from "react";
import type { FesToolOutput } from "@whirl/backend/convex/fes/schemas";

import type { RequestPrefill } from "@/components/requests/request-service-form";
import { BrandsTab } from "./company-tab-brands";
import { CoverageTab, CredentialsTab, CompanyTab, OverviewTab } from "./company-tab-sections";
import { isManufacturerListing } from "./fes-format";

export type CompanyProfile = FesToolOutput<"get_company">;
export type CompanyTabId = "overview" | "brands" | "coverage" | "credentials" | "company";
export type CompanyTabProps = {
  profile: CompanyProfile;
  /** Filled in on the Request service form. */
  requestPrefill?: RequestPrefill;
  /** The saved result the profile was opened from. Its card in the chat has the
   *  same Request service form, and the same receipt. */
  savedPhase?: string;
  onNavigate: (tab: CompanyTabId) => void;
};

/* The five profile tabs, in prototype order. A table, not a switch, so the
   tab strip and the bodies can't disagree. */
export const COMPANY_TABS: {
  id: CompanyTabId;
  label: string;
  count?: (profile: CompanyProfile) => number;
  Body: ComponentType<CompanyTabProps>;
}[] = [
  { id: "overview", label: "Overview", Body: OverviewTab },
  { id: "brands", label: "Brands and services", count: (p) => p.brands.length, Body: BrandsTab },
  { id: "coverage", label: "Coverage and locations", count: (p) => p.locations.length, Body: CoverageTab },
  {
    id: "credentials",
    label: "Credentials",
    count: (p) => p.memberships.length + p.brands.filter(isManufacturerListing).length + p.credentials.length,
    Body: CredentialsTab,
  },
  { id: "company", label: "Company", Body: CompanyTab },
];
