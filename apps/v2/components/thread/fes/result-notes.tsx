import { IconChevronDown } from "@tabler/icons-react";

import { Notes } from "./fes-ui";

/* What to know before calling anyone on a list of companies: one plain line
   about what nobody has confirmed, with the finer points behind "Details".
   A note that changes what the list means stays in view, and so does
   everything when there is no line to put it behind. */
export function ResultNotes({
  line,
  details,
  notes,
}: {
  line: string | null;
  details: string[];
  notes: string[];
}) {
  const inView = line ? notes : [...details, ...notes];
  if (!line && inView.length === 0) return null;

  return (
    <div className="flex flex-col gap-0.5">
      {line && details.length > 0 ? (
        <details className="group/notes text-[12px]/4 text-muted-foreground">
          <summary className="cursor-pointer list-none rounded-sm py-1 transition-colors duration-150 hover:text-foreground [&::-webkit-details-marker]:hidden">
            {line}{" "}
            <span className="inline-flex items-center gap-0.5 font-medium text-foreground/80">
              Details
              <IconChevronDown
                size={12}
                className="transition-transform duration-150 group-open/notes:rotate-180"
              />
            </span>
          </summary>
          <div className="mb-1 border-l border-border pl-2.5">
            <Notes notes={details} />
          </div>
        </details>
      ) : (
        <Notes notes={line ? [line] : []} />
      )}
      <Notes notes={inView} />
    </div>
  );
}

/** What to ask about, given what isn't confirmed for at least one company.
 *  Null when there is nothing left to ask. */
export function whatToConfirm({ hours, area }: { hours: boolean; area: boolean }): string | null {
  if (hours && area) return "Call first to confirm their hours and that they cover your area.";
  if (hours) return "Call first to confirm their hours.";
  if (area) return "Call first to confirm that they cover your area.";
  return null;
}
