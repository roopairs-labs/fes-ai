import { ORDER_FILTERS, type OrderFilter } from "./order-model";

/* The list's status filter: wells like the settings capsules, sized to
   their labels, each with its count. The row wraps rather than scrolls, so
   the picked filter (All, by default, at the end) is never cut off on a
   narrow phone. */

export function OrderFilters({
  value,
  counts,
  onChange,
}: {
  value: OrderFilter;
  counts: Record<OrderFilter, number>;
  onChange: (value: OrderFilter) => void;
}) {
  return (
    <div
      role="radiogroup"
      aria-label="Filter orders"
      className="flex flex-wrap gap-1.5"
    >
      {ORDER_FILTERS.map(({ value: option, label }) => {
        const selected = value === option;
        return (
          <button
            key={option}
            type="button"
            role="radio"
            aria-checked={selected}
            onClick={() => onChange(option)}
            className={`flex h-8 shrink-0 cursor-pointer coarse:h-9 items-center gap-1.5 rounded-full px-3 text-[13px]/4 font-medium whitespace-nowrap transition-[background-color,color] duration-150 outline-none focus-visible:ring-2 focus-visible:ring-ring ${
              selected
                ? "bg-primary text-primary-foreground"
                : "bg-well text-muted-foreground shadow-[inset_0_0_0_1px_var(--well-outline),inset_0_1px_0_0_var(--well-highlight)] hover:bg-[color-mix(in_oklch,var(--well),var(--foreground)_5%)] hover:text-foreground"
            }`}
          >
            {label}
            <span className={`tabular-nums ${selected ? "opacity-70" : "opacity-60"}`}>
              {counts[option]}
            </span>
          </button>
        );
      })}
    </div>
  );
}
