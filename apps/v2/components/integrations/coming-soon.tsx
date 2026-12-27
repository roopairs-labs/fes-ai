"use client";

import { motion } from "motion/react";

import { IntegrationLogo } from "@/components/integration-logo";
import type { ComingSoonItem } from "@/lib/integration-list";
import { listLayout } from "@/lib/list-motion";
import { GroupHeading } from "./card-group";

/** Apps we plan to connect. Names only: there is nothing to press yet. */
export function ComingSoon({ items }: { items: readonly ComingSoonItem[] }) {
  return (
    <motion.section layout="position" transition={listLayout} className="mb-7">
      <GroupHeading title="Coming soon" />
      <ul className="flex flex-wrap gap-2">
        {items.map(({ id, name, logo }) => (
          <li
            key={id}
            className="flex items-center gap-2 rounded-xl border border-border py-1.5 pr-3 pl-1.5 text-[12.5px] text-muted-foreground"
          >
            <IntegrationLogo name={name} logoUrl={logo.url} tile={logo.tile} size={24} />
            {name}
          </li>
        ))}
      </ul>
    </motion.section>
  );
}
