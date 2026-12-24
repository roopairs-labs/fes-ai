"use client";

import { useState } from "react";

import {
  useCatalogSearch,
  type Connection,
  type Revocation,
} from "@/lib/connectors-data";
import { errorText } from "@/lib/integrations-data";
import { SettingsCard, SettingsSearchRow } from "../settings-rows";
import { RowSkeletons } from "../integrations/installed-row";
import { ConnectorList } from "./connector-list";

/* The "More" view: everything in Composio's catalog, searched live. An
   empty query shows the most-used toolkits. */

export function CatalogSearch({
  connections,
  revocations,
}: {
  connections: Connection[];
  revocations: Revocation[];
}) {
  const [query, setQuery] = useState("");
  const { results, error } = useCatalogSearch(query.trim(), true);

  return (
    <SettingsCard>
      <SettingsSearchRow
        value={query}
        onChange={setQuery}
        placeholder="Search every connector"
      />
      {error ? (
        <p className="p-4 text-sm text-destructive">
          {errorText(error, "Couldn't search connectors. Try again.")}
        </p>
      ) : results === null ? (
        <RowSkeletons rows={3} />
      ) : results.length === 0 ? (
        <p className="p-4 text-sm text-muted-foreground">
          Nothing matches &ldquo;{query.trim()}&rdquo;. Try a shorter name.
        </p>
      ) : (
        <ConnectorList
          cards={results}
          connections={connections}
          revocations={revocations}
        />
      )}
    </SettingsCard>
  );
}
