"use client";

import { motion } from "motion/react";
import type { FesDataSheet } from "@whirl/backend/convex/fesData/sheet/types";

import { rise } from "@/lib/motion";
import { Notes } from "../fes/fes-ui";
import { Offers } from "./offers";
import { Section } from "./section";

export function FesDataCard({ sheet, animate }: { sheet: FesDataSheet; animate: boolean }) {
  return (
    <motion.section
      {...(animate ? rise(0) : { initial: false })}
      className="mb-2 flex w-full max-w-xl flex-col gap-2"
      aria-label={sheet.heading}
    >
      <p className="text-[12.5px]/4 break-words text-muted-foreground">{sheet.heading} · FES Data</p>
      {sheet.sections.map((section, index) => (
        <Section key={index} section={section} />
      ))}
      {sheet.offers.length > 0 && <Offers offers={sheet.offers} />}
      <Notes notes={sheet.notes} />
    </motion.section>
  );
}
