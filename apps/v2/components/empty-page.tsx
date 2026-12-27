import type { ReactNode } from "react";
import type { Icon } from "@tabler/icons-react";

/** A page with nothing on it yet: what will be here, how it gets here, and
 *  the button that starts it. */
export function EmptyPage({
  icon: PageIcon,
  title,
  body,
  action,
}: {
  icon: Icon;
  title: string;
  body: string;
  action?: ReactNode;
}) {
  return (
    <div className="flex flex-col items-center gap-3 rounded-xl border border-dashed border-border px-6 py-10 text-center">
      <span className="flex size-10 items-center justify-center rounded-full bg-muted text-muted-foreground">
        <PageIcon size={18} />
      </span>
      <div className="max-w-sm">
        <h2 className="text-[14px] font-semibold tracking-tight">{title}</h2>
        <p className="mt-1 text-[13px]/5 text-muted-foreground">{body}</p>
      </div>
      {action}
    </div>
  );
}
