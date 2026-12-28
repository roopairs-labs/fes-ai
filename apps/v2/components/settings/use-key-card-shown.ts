import { useEffect, useState } from "react";
import { useIsPresent } from "motion/react";

import { settingsPath } from "@/lib/settings-sections";

/* Every key card and key form on the page, less the ones being folded away. */
const staying = new Set<symbol>();

const onPage = () => window.location.pathname === settingsPath("models");

/** Whether the person can see what a key card says, asked when there's
 *  something to say. Leaving the page changes the address at once. The card
 *  itself stays until it has faded out, seconds later on a slow machine. */
export function useKeyCardShown() {
  const [self] = useState(() => Symbol());
  const isPresent = useIsPresent();

  useEffect(() => {
    if (!isPresent) return;
    staying.add(self);
    return () => void staying.delete(self);
  }, [isPresent, self]);

  return {
    /** This one, which alone has the message. */
    isThisShown: () => onPage() && staying.has(self),
    /** Any, for what the saved key says in all of them. The person can leave
     *  and come back to a new card before an answer arrives. */
    isAnyShown: () => onPage() && staying.size > 0,
  };
}
