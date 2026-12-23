// The connectors Settings shows by default, in this order. Picked for food
// equipment service businesses: mail and calendar for dispatch, sheets and
// drive for price lists and manuals, accounting, CRM, and texting. Everything
// else in Composio's catalog is reachable through the "More" search.
//
// `tools` optionally pins the tools a connection exposes. Leave it out to
// expose the whole toolkit (Whirl's gateway still reads at most 40 tools per
// server, see MAX_MCP_TOOLS).
export type CuratedToolkit = {
  slug: string;
  /** Shown until the catalog sync has fetched Composio's own name and logo. */
  name: string;
  tools?: string[];
};

export const CURATED_TOOLKITS: readonly CuratedToolkit[] = [
  { slug: "gmail", name: "Gmail" },
  { slug: "googlecalendar", name: "Google Calendar" },
  { slug: "googlesheets", name: "Google Sheets" },
  { slug: "googledrive", name: "Google Drive" },
  { slug: "outlook", name: "Outlook" },
  { slug: "slack", name: "Slack" },
  { slug: "quickbooks", name: "QuickBooks" },
  { slug: "hubspot", name: "HubSpot" },
  { slug: "salesforce", name: "Salesforce" },
  { slug: "notion", name: "Notion" },
  { slug: "airtable", name: "Airtable" },
  { slug: "twilio", name: "Twilio" },
];

export function curatedToolkit(slug: string): CuratedToolkit | undefined {
  return CURATED_TOOLKITS.find((t) => t.slug === slug);
}

/** Toolkit slugs are lowercase identifiers; anything else is junk input. */
export function normalizeToolkitSlug(raw: string): string | null {
  const slug = raw.trim().toLowerCase();
  return /^[a-z0-9_-]{1,64}$/.test(slug) ? slug : null;
}
