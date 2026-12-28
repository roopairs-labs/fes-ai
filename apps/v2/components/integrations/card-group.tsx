"use client";

import { AnimatePresence, motion } from "motion/react";

import type { IntegrationItem } from "@/lib/integration-list";
import { listExit, listItem, listLayout, listStagger } from "@/lib/list-motion";
import { IntegrationCard, type CardActions } from "./integration-card";

/** Two columns when both have room for an app's name next to its button. By the
 *  grid's own width, because the sidebar takes a share of the window. */
export const CARD_GRID = "grid gap-3 grid-cols-[repeat(auto-fill,minmax(min(100%,20rem),1fr))]";

/** A titled group of cards on the Integrations page. */
export function CardGroup({
  title,
  description,
  items,
  busy,
  actions,
}: {
  title: string;
  description?: string;
  items: readonly IntegrationItem[];
  busy: string | null;
  actions: CardActions;
}) {
  return (
    // Position only: a card that grows a line would otherwise stretch its text
    // on the way. The group moves too, so its heading keeps up with its cards.
    <motion.section layout="position" transition={listLayout} className="mb-7">
      <GroupHeading title={title} description={description} />
      <motion.ul
        variants={listStagger}
        initial="hidden"
        animate="show"
        className={`relative ${CARD_GRID}`}
      >
        {/* popLayout lets the cards that stay glide into place as search
            filters the others out. */}
        <AnimatePresence mode="popLayout" initial={false}>
          {items.map((item) => (
            <motion.li
              key={item.id}
              layout="position"
              transition={listLayout}
              variants={listItem}
              exit={listExit}
              className="min-w-0"
            >
              <IntegrationCard item={item} busy={busy === item.id} actions={actions} />
            </motion.li>
          ))}
        </AnimatePresence>
      </motion.ul>
    </motion.section>
  );
}

export function GroupHeading({ title, description }: { title: string; description?: string }) {
  return (
    <div className="mb-2.5 px-1">
      <h2 className="text-[13.5px] font-semibold tracking-tight">{title}</h2>
      {description && <p className="mt-0.5 text-[12.5px] text-muted-foreground">{description}</p>}
    </div>
  );
}
