import type { FesDataSource } from "@whirl/backend/convex/fesData/sheet/types";

import { safeHref } from "../fes/fes-format";
import { TAP_AREA } from "../fes/fes-ui";
import { cn } from "@/lib/utils";
import { formatDay } from "./dates";

export function ExternalLink({ url, children }: { url: string; children: string }) {
  const href = safeHref(url);
  if (!href) return <span>{children}</span>;
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className={cn(TAP_AREA, "underline decoration-foreground/25 underline-offset-2 hover:text-foreground")}
    >
      {children}
    </a>
  );
}

/** Where a fact comes from and the day it was checked. */
export function SourceLine({ source, checkedAt }: { source: FesDataSource; checkedAt: string }) {
  const name = [source.name, source.locator].filter(Boolean).join(", ");
  return (
    <p className="text-[12px]/4 break-words text-muted-foreground">
      Source: {source.url ? <ExternalLink url={source.url}>{name}</ExternalLink> : name} · Checked {formatDay(checkedAt)}
    </p>
  );
}
