"use client";

import { useEffect, useRef } from "react";

import type { CatalogCategory } from "@whirl/backend/convex/connectors/categories";
import { matchCount, SearchStatus } from "@/components/search-status";
import { plural } from "@/components/thread/fes/fes-format";
import { Button } from "@/components/ui/button";
import { CATALOG_PAGE, useCatalogPages, useCatalogSearch } from "@/lib/connectors-data";
import {
  browseApps,
  needsAttention,
  searchApps,
  type ComingSoonItem,
  type IntegrationItem,
} from "@/lib/integration-list";
import { AppGrid, AppGridLoading } from "./app-grid";
import { GroupHeading } from "./card-group";
import { ALL_TOOLKITS } from "./category-menu";
import type { CardActions } from "./integration-card";
import { NothingFound } from "./nothing-found";

type AppsProps = {
  listed: { apps: readonly IntegrationItem[]; soon: readonly ComingSoonItem[] };
  busy: string | null;
  actions: CardActions;
};

/** Cards that show under "Needs attention" aren't repeated. */
const settled = (items: IntegrationItem[]) => items.filter((item) => !needsAttention(item));

const dimmed = (waiting: boolean) =>
  `transition-opacity duration-200 ${waiting ? "opacity-60" : ""}`;

/** Every app, or one category's, a page at a time. */
export function CatalogApps({
  category,
  listed,
  busy,
  actions,
}: AppsProps & { category: CatalogCategory | null }) {
  const { page, loading, loadingMore, canLoadMore, loadMore } = useCatalogPages(category);
  const pressed = useRef(false);
  const section = useRef<HTMLElement>(null);
  const items = page && settled(browseApps(page.cards, listed, page.category, CATALOG_PAGE));

  /* The button goes away with the last page, so the keyboard moves off it. */
  useEffect(() => {
    if (loadingMore || !pressed.current) return;
    pressed.current = false;
    if (!canLoadMore) section.current?.focus({ preventScroll: true });
  }, [loadingMore, canLoadMore]);
  const grew = page !== null && page.cards.length > CATALOG_PAGE;

  return (
    <section ref={section} tabIndex={-1} aria-busy={loading} className="mb-7 outline-none">
      <GroupHeading title={category ?? ALL_TOOLKITS} />
      {items ? (
        <div className={dimmed(loading)}>
          <AppGrid items={items} busy={busy} actions={actions} />
        </div>
      ) : (
        <AppGridLoading />
      )}
      <SearchStatus text={grew && items && !loadingMore ? `${plural(items.length, "app")} shown.` : ""} />
      {(canLoadMore || loadingMore) && !loading && (
        <div className="mt-4 flex justify-center">
          <Button
            variant="secondary"
            aria-disabled={loadingMore}
            onClick={() => {
              pressed.current = true;
              loadMore();
            }}
          >
            {loadingMore ? "Loading…" : "Load more"}
          </Button>
        </div>
      )}
    </section>
  );
}

/** What a search finds, in the whole catalog when there is one. The apps the
 *  page knows already show at once. */
export function FoundApps({
  query,
  catalog,
  listed,
  soon,
  busy,
  actions,
}: AppsProps & { query: string; catalog: boolean; soon: number }) {
  const { results, failed, searching } = useCatalogSearch(query, catalog);
  const found = searchApps(results ?? [], listed, query);
  const items = settled(found);
  const count = found.length + soon;

  return (
    <section aria-busy={searching} className="mb-7">
      <SearchStatus
        text={
          searching ? "" : count === 0 ? `Nothing matching “${query}”.` : matchCount(count, "integration", query)
        }
      />
      {items.length > 0 && (
        <div className={dimmed(searching && results !== null)}>
          <AppGrid items={items} busy={busy} actions={actions} />
        </div>
      )}
      {searching && results === null && items.length === 0 && <AppGridLoading cards={4} />}
      {failed && (
        <p role="alert" className="mt-3 px-1 text-[13px] text-destructive">
          Couldn&apos;t search every app. Try again in a moment.
        </p>
      )}
      {!searching && !failed && count === 0 && <NothingFound query={query} />}
    </section>
  );
}
