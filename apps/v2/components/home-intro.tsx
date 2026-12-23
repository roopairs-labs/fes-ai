"use client";

import { useEffect, useState } from "react";
import { IconGhost2Filled } from "@tabler/icons-react";
import { AnimatePresence, motion } from "motion/react";

import { FES_STARTERS } from "@/lib/fes-starters";
import { useShowSuggestionsPref } from "@/lib/home-prefs";
import { pickIncognitoTagline, useIncognitoState } from "@/lib/incognito";
import { EASE_OUT, pinRasterPath, rise, SHED_BLUR } from "@/lib/motion";

/* The home face's dressing around the composer: a two-tone headline above
   (the fact in ink, the explanation in grey, same size), starter chips
   below. Split out so the chat face (chat-view.tsx) can fade these away
   while the composer glides to the bottom of a thread.

   The headline is static, so the server renders the real thing and the
   first paint is final: no cached name, no boot script, no entrance. */

const HEADLINE_CLASS =
  "text-balance text-[24px]/[30px] font-normal tracking-[-0.02em] md:text-[32px]/[40px]";

const blurSwap = {
  initial: { opacity: 0, y: 10, filter: "blur(4px)" },
  animate: {
    opacity: 1,
    y: 0,
    filter: "blur(0px)",
    transitionEnd: SHED_BLUR,
  },
  exit: {
    opacity: 0,
    y: -8,
    filter: "blur(4px)",
    transition: { duration: 0.14, ease: [0.4, 0, 1, 1] as const },
  },
  transition: {
    opacity: { duration: 0.28, ease: EASE_OUT },
    filter: { duration: 0.28, ease: EASE_OUT },
    y: { type: "spring" as const, stiffness: 380, damping: 30 },
  },
};

export function HomeGreeting() {
  /* Incognito: the headline steps aside for a tagline, re-rolled on every
     entry, swapped with the same blur-crossfade. */
  const { enabled: incognito } = useIncognitoState();
  const [tagline, setTagline] = useState(pickIncognitoTagline);
  useEffect(() => {
    if (incognito) setTagline(pickIncognitoTagline());
  }, [incognito]);

  return (
    <div className="mb-7 flex min-h-[60px] items-end justify-center text-center md:min-h-20">
      <AnimatePresence mode="popLayout" initial={false}>
        {incognito ? (
          <motion.div
            key="incognito"
            {...blurSwap}
            transformTemplate={pinRasterPath}
            className="flex items-center justify-center gap-3"
          >
            <IconGhost2Filled size={28} className="text-foreground-soft" />
            <h1 className={HEADLINE_CLASS}>{tagline}</h1>
          </motion.div>
        ) : (
          <motion.h1
            key="headline"
            {...blurSwap}
            transformTemplate={pinRasterPath}
            className={HEADLINE_CLASS}
          >
            Find anything in food equipment.{" "}
            <span className="text-muted-foreground md:block">
              Service companies, parts, brands and reps, by ZIP.
            </span>
          </motion.h1>
        )}
      </AnimatePresence>
    </div>
  );
}

/* Starter chips: light pills that send their question the moment they're
   clicked. Hidden with the "starters on the home screen" preference. */
export function HomeSuggestions({
  onPick,
}: {
  onPick: (prompt: string) => void;
}) {
  const [showSuggestions] = useShowSuggestionsPref();
  if (!showSuggestions) return null;

  return (
    <motion.ul
      {...rise(0.06)}
      aria-label="Try asking"
      className="mt-4 flex flex-wrap justify-center gap-2"
    >
      {FES_STARTERS.map((prompt) => (
        <li key={prompt}>
          <button
            type="button"
            onClick={() => onPick(prompt)}
            className="h-8 cursor-pointer rounded-full bg-well px-3.5 text-[13px] text-foreground-soft transition-colors duration-150 hover:bg-accent hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring active:bg-accent-pressed"
          >
            {prompt}
          </button>
        </li>
      ))}
    </motion.ul>
  );
}
