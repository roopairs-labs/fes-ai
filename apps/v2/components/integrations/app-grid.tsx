"use client";

import { motion } from "motion/react";

import { Skeleton } from "@/components/ui/skeleton";
import { CATALOG_PAGE } from "@/lib/connectors-data";
import type { IntegrationItem } from "@/lib/integration-list";
import { EASE_OUT } from "@/lib/motion";
import { CARD_GRID } from "./card-group";
import { IntegrationCard, type CardActions } from "./integration-card";

/** Cards from the catalog. There can be hundreds, so they only fade in: moving
 *  each one, as CardGroup does, would mean measuring them all on every change. */
export function AppGrid({
  items,
  busy,
  actions,
}: {
  items: readonly IntegrationItem[];
  busy: string | null;
  actions: CardActions;
}) {
  return (
    <ul className={CARD_GRID}>
      {items.map((item) => (
        <motion.li
          key={item.id}
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          transition={{ duration: 0.2, ease: EASE_OUT }}
          className="min-w-0"
        >
          <IntegrationCard item={item} busy={busy === item.id} actions={actions} />
        </motion.li>
      ))}
    </ul>
  );
}

/** As many as a page of apps, so that what is below it hardly moves when they
 *  arrive. */
export function AppGridLoading({ cards = CATALOG_PAGE }: { cards?: number }) {
  return (
    <div className={CARD_GRID}>
      {Array.from({ length: cards }, (_, index) => (
        <Skeleton key={index} className="h-[104px] rounded-xl" />
      ))}
    </div>
  );
}
