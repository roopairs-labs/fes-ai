import { IconChevronDown } from "@tabler/icons-react";
import { countsTheList } from "@whirl/backend/convex/fes/provenance";
import type { CompanyCard } from "@whirl/backend/convex/fes/schemas";

import { Notes } from "./fes-ui";

const MORE_COMPANIES = "More companies match. Ask to narrow it down.";

/* What to know before calling anyone on the list. The directory's notes that
   only count what each row already says fold behind one plain line. A note
   about who is missing from the list stays in view. */
export function ListingNotes({
  cards,
  notes,
  hasMore,
}: {
  cards: CompanyCard[];
  notes: string[];
  hasMore: boolean;
}) {
  const line = whatToConfirm(cards);
  const counts = line ? notes.filter(countsTheList) : [];
  const others = notes.filter((note) => !counts.includes(note));
  if (hasMore) others.push(MORE_COMPANIES);
  if (!line && others.length === 0) return null;

  return (
    <div className="flex flex-col gap-0.5">
      {counts.length > 0 ? (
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
            <Notes notes={counts} />
          </div>
        </details>
      ) : (
        <Notes notes={line ? [line] : []} />
      )}
      <Notes notes={others} />
    </div>
  );
}

/** What nobody has confirmed about at least one company here, as the thing to
 *  ask. Coverage is only known to be missing when the search had a place. */
function whatToConfirm(cards: CompanyCard[]): string | null {
  const hours = cards.some((card) => card.hours?.state !== "as_published");
  const area = cards.some((card) => card.coverage?.state === "unknown");
  if (hours && area) return "Call first to confirm their hours and that they cover your area.";
  if (hours) return "Call first to confirm their hours.";
  if (area) return "Call first to confirm that they cover your area.";
  return null;
}
