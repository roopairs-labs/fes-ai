import { INTEGRATIONS } from "../integrationRegistry/entries";

// The connectors Settings shows by default: every live entry in the registry
// that connects through Composio, in the registry's order. Everything else in
// Composio's catalog is reachable through the "More" search.
//
// `tools` optionally pins the tools a connection exposes. Leave it out to
// expose the whole toolkit.
export type CuratedToolkit = {
  slug: string;
  /** Shown until the catalog sync has fetched Composio's own name and logo. */
  name: string;
  tools?: string[];
};

export const CURATED_TOOLKITS: readonly CuratedToolkit[] = INTEGRATIONS.flatMap((entry) =>
  entry.status === "live" && entry.connect.kind === "composio"
    ? [{ slug: entry.connect.toolkit, name: entry.name, tools: entry.connect.tools }]
    : [],
);

export function curatedToolkit(slug: string): CuratedToolkit | undefined {
  return CURATED_TOOLKITS.find((t) => t.slug === slug);
}

/** Toolkit slugs are lowercase identifiers; anything else is junk input. */
export function normalizeToolkitSlug(raw: string): string | null {
  const slug = raw.trim().toLowerCase();
  return /^[a-z0-9_-]{1,64}$/.test(slug) ? slug : null;
}
