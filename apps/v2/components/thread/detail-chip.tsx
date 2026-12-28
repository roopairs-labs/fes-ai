import type { ReactNode } from "react";

/** A small flat chip: an icon, a name, and one line about it. */
export function DetailChip({
  icon,
  name,
  detail,
}: {
  icon: ReactNode;
  name: string;
  detail: string;
}) {
  return (
    <div className="flex w-52 items-center gap-2.5 rounded-2xl bg-black/[0.05] px-3 py-2 dark:bg-white/[0.06]">
      {icon}
      <div className="min-w-0 flex-1">
        <div className="truncate text-[13px]/4.5 font-medium">{name}</div>
        <div className="mt-0.5 truncate text-[11.5px]/[14px] text-muted-foreground tabular-nums">
          {detail}
        </div>
      </div>
    </div>
  );
}
