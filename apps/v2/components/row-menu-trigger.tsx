import { IconDots } from "@tabler/icons-react";

import { DropdownMenuTrigger } from "@/components/ui/dropdown-menu";

/* The ⋯ at the end of a chat or folder row. It overlays the row button (real
   nesting would be invalid HTML) and fades in when the row is hovered, or
   stays visible on touch, where hover doesn't exist. There the ::before layer
   is an invisible hit area as tall as the row and 44px wide: a thumb that
   just missed the dots would open the row instead. */
export function RowMenuTrigger({ "aria-label": ariaLabel }: { "aria-label": string }) {
  return (
    <DropdownMenuTrigger
      aria-label={ariaLabel}
      className="absolute top-1/2 right-1 flex size-6 -translate-y-1/2 cursor-pointer items-center justify-center rounded-md text-foreground-soft opacity-0 transition-opacity duration-150 group-hover/row:opacity-100 focus-visible:opacity-100 data-popup-open:opacity-100 coarse:opacity-100 coarse:before:absolute coarse:before:-inset-y-1.25 coarse:before:-right-4 coarse:before:-left-1"
    >
      <IconDots size={16} />
    </DropdownMenuTrigger>
  );
}
