import { Button } from "@/components/ui/button";
import { EmptyState } from "./empty-state";

/** In place of the cards when there are none. `onShowAll` leaves the
 *  "Connected" view for every app. */
export function NothingFound({ query, onShowAll }: { query: string; onShowAll?: () => void }) {
  const showAll = onShowAll && (
    <Button size="sm" className="mt-1" onClick={onShowAll}>
      See all integrations
    </Button>
  );
  if (query) {
    return (
      <EmptyState
        title={`Nothing matching "${query}"`}
        body="Try a different name, or clear the search to see everything."
        action={showAll}
      />
    );
  }
  return (
    <EmptyState
      title="Nothing connected yet"
      body="Apps you connect show up here, with their status and a way to disconnect them."
      action={showAll}
    />
  );
}
