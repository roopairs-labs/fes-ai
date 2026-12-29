"use client";

import { useState } from "react";

/* What a screen reader is told when a row changes while the page is open.
   Nothing on arrival: the row can be read then. */
export function ChangeAnnouncement({ text }: { text: string }) {
  const [arrivedWith] = useState(text);
  const [changed, setChanged] = useState(false);
  if (!changed && text !== arrivedWith) setChanged(true);
  return (
    <p role="status" className="sr-only">
      {changed ? text : ""}
    </p>
  );
}
