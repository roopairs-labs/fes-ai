"use client";

import { motion } from "motion/react";

import type { ComingSoonItem } from "@/lib/integration-list";
import { listLayout } from "@/lib/list-motion";
import { GroupHeading } from "./card-group";
import { ItemLogoTile } from "./integration-card";

/** Apps we plan to connect. Names only: there is nothing to press yet. */
export function ComingSoon({ items }: { items: readonly ComingSoonItem[] }) {
  return (
    <motion.section layout="position" transition={listLayout} className="mb-7">
      <GroupHeading title="Coming soon" />
      <ul className="flex flex-wrap gap-2">
        {items.map((item) => (
          <li
            key={item.id}
            className="flex items-center gap-2 rounded-xl border border-border py-1.5 pr-3 pl-1.5 text-[12.5px] text-muted-foreground"
          >
            <ItemLogoTile name={item.name} logo={item.logo} size={24} />
            {item.name}
          </li>
        ))}
      </ul>
    </motion.section>
  );
}
