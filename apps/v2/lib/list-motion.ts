import type { Transition, Variants } from "motion/react";

import { EASE_OUT } from "./motion";

/* How the store and Integrations lists arrive and leave: rows fade up a beat
   apart, and a row that goes shrinks away while its neighbours close in. */

export const listStagger: Variants = {
  hidden: {},
  show: { transition: { staggerChildren: 0.03 } },
};

export const listItem: Variants = {
  hidden: { opacity: 0, y: 4 },
  show: { opacity: 1, y: 0, transition: { duration: 0.25, ease: EASE_OUT } },
};

/** For anything with `layout`: how it moves when what is around it changes. */
export const listLayout: Transition = { layout: { duration: 0.25, ease: EASE_OUT } };

export const listExit = {
  opacity: 0,
  scale: 0.96,
  transition: { duration: 0.15, ease: EASE_OUT },
};
