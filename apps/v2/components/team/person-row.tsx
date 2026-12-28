import type { ReactNode } from "react";

import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";

/** One row of the Team list, for a member or an invite: who it is, their role,
 *  and what can be done. Until the list has the full width of a Settings page,
 *  the role and buttons go under the name, so an email gets a line to itself. */
export function PersonRow({
  name,
  badge,
  detail,
  role,
  actions,
  children,
}: {
  name: string;
  badge?: string;
  detail: ReactNode;
  role: ReactNode;
  /** Left out for people who can't change anything. */
  actions?: ReactNode;
  /** Anything that needs the row's full width. */
  children?: ReactNode;
}) {
  return (
    <li className="@container">
      <div
        className={cn(
          "flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3 @min-[41.5rem]:grid coarse:[&_button]:h-9",
          actions === undefined
            ? "@min-[41.5rem]:grid-cols-[minmax(0,1fr)_auto]"
            : "@min-[41.5rem]:grid-cols-[minmax(0,1fr)_5.5rem_14rem]",
        )}
      >
        <div className="min-w-0 basis-full">
          <div className="flex flex-wrap items-center gap-x-2 text-sm font-medium">
            <span className="min-w-0 [overflow-wrap:anywhere]">{name}</span>
            {badge && (
              <span className="rounded-full bg-muted px-2 py-0.5 text-[11px]/4 font-medium text-muted-foreground">
                {badge}
              </span>
            )}
          </div>
          <div className="mt-0.5 text-[13px]/[18px] text-muted-foreground [overflow-wrap:anywhere]">{detail}</div>
        </div>
        <div className="text-[13px]">{role}</div>
        {actions !== undefined && (
          <div className="ml-auto flex items-center justify-end text-right text-[12px] text-muted-foreground">
            {actions}
          </div>
        )}
        {children && <div className="col-span-full basis-full">{children}</div>}
      </div>
    </li>
  );
}

/** Why a row has no buttons, lined up with the ones above and below. */
export function RowNote({ children }: { children: ReactNode }) {
  return <span className="px-2.5">{children}</span>;
}

/** The size of two rows, while the list is on its way. */
export function PeopleSkeleton({ label }: { label: string }) {
  return (
    <div role="status" aria-label={label} className="divide-y divide-border">
      {["w-28", "w-36"].map((width) => (
        <div key={width} className="px-4 py-3">
          <Skeleton className={cn("h-5", width)} />
          <Skeleton className="mt-1.5 h-3 w-44" />
        </div>
      ))}
    </div>
  );
}
