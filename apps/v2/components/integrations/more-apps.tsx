"use client";

import { useCatalogSearch } from "@/lib/connectors-data";
import {
  catalogItem,
  isListed,
  type ComingSoonItem,
  type IntegrationItem,
} from "@/lib/integration-list";
import { errorText } from "@/lib/integrations-data";
import { useTeamAccess } from "@/lib/team-context";
import { Skeleton } from "@/components/ui/skeleton";
import { CardGroup, GroupHeading } from "./card-group";
import type { CardActions } from "./integration-card";

const TITLE = "More apps";
const DESCRIPTION = "We haven't tested these with FES AI yet, so some may not work.";

/** Composio's wider catalog, for the page's own search box. With nothing
 *  typed it shows the most used apps. Anything the page already lists is left
 *  out, so an app has one card. A platform admin does find the coming soon
 *  ones: an app goes live once somebody has tried it for real. */
export function MoreApps({
  query,
  listed,
  busy,
  actions,
}: {
  query: string;
  listed: { apps: readonly IntegrationItem[]; soon: readonly ComingSoonItem[] };
  busy: string | null;
  actions: CardActions;
}) {
  const { results, error, searching } = useCatalogSearch(query, true);
  const tester = useTeamAccess()?.platformAdmin === true;
  const known = tester ? { ...listed, soon: [] } : listed;
  const items = results?.filter((card) => !isListed(card, known)).map((card) => catalogItem(card));

  if (items && items.length > 0) {
    return (
      <div
        aria-busy={searching}
        className={`transition-opacity duration-200 ${searching ? "opacity-60" : ""}`}
      >
        <CardGroup
          title={TITLE}
          description={DESCRIPTION}
          items={items}
          busy={busy}
          actions={actions}
        />
      </div>
    );
  }
  return (
    <section className="mb-7">
      <GroupHeading title={TITLE} description={DESCRIPTION} />
      {error ? (
        <p role="alert" className="px-1 text-[13px] text-destructive">
          {errorText(error, "Couldn't search for more apps. Try again.")}
        </p>
      ) : items && !searching ? (
        <p className="px-1 text-[13px] text-muted-foreground">
          {query ? <>No other app matches &ldquo;{query}&rdquo;.</> : "No other apps right now."}
        </p>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2">
          {Array.from({ length: 4 }, (_, index) => (
            <Skeleton key={index} className="h-[70px] rounded-xl" />
          ))}
        </div>
      )}
    </section>
  );
}
