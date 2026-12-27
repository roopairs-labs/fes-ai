import { IconAlertTriangle, IconCheck } from "@tabler/icons-react";

import type { TestConnectionResult } from "@/lib/mcp-servers";
import { cn } from "@/lib/utils";

/** Tools named in the result. The count covers all of them. */
const SHOWN_TOOLS = 6;

/** How a connection test went, or why a save didn't go through. */
export function ConnectionResult({ result }: { result: TestConnectionResult }) {
  const { ok, toolCount, tools, error } = result;
  const usable = ok && toolCount > 0;
  const Icon = usable ? IconCheck : IconAlertTriangle;
  const names = tools.slice(0, SHOWN_TOOLS).map((tool) => tool.name);

  return (
    <div
      role={ok ? "status" : "alert"}
      className={cn(
        "flex items-start gap-2 rounded-lg px-3 py-2 text-[12.5px]",
        usable
          ? "bg-emerald-500/[0.08] text-emerald-700 dark:bg-emerald-400/[0.1] dark:text-emerald-300"
          : ok
            ? "bg-amber-500/[0.08] text-amber-700 dark:bg-amber-400/[0.1] dark:text-amber-300"
            : "bg-destructive/[0.08] text-destructive",
      )}
    >
      {ok && <Icon size={15} stroke={2.25} className="mt-px shrink-0" />}
      {/* Tool names and server errors are both arbitrary strings: they wrap
          inside the banner rather than widening it. */}
      <span className="min-w-0 break-words">
        {usable ? (
          <>
            Connected · {toolCount} {toolCount === 1 ? "tool" : "tools"}
            {names.length > 0 && (
              <span className="opacity-70">
                {" "}
                ({names.join(", ")}
                {tools.length > SHOWN_TOOLS ? ", …" : ""})
              </span>
            )}
          </>
        ) : ok ? (
          "Connected, but this server has no tools yet, so chats can't use it."
        ) : (
          (error ?? "Couldn't connect.")
        )}
      </span>
    </div>
  );
}
