"use client";

import { useEffect, useState } from "react";

import { plural } from "@/components/thread/fes/fes-format";

/* What a search found, for a screen reader. The list below the box changes
   without a word otherwise. It waits for a pause in the typing, so it says one
   result instead of one for every letter. */

const PAUSE_MS = 700;

/** "3 integrations match “google”." */
export const matchCount = (count: number, what: string, query: string) =>
  `${plural(count, what)} ${count === 1 ? "matches" : "match"} “${query}”.`;

export function SearchStatus({ text }: { text: string }) {
  const [said, setSaid] = useState("");

  useEffect(() => {
    const timer = setTimeout(() => setSaid(text), PAUSE_MS);
    return () => clearTimeout(timer);
  }, [text]);

  return (
    <p role="status" className="sr-only">
      {said}
    </p>
  );
}
