"use client";

import { IconCategoryFilled, IconChevronDown } from "@tabler/icons-react";

import {
  CATALOG_CATEGORIES,
  type CatalogCategory,
} from "@whirl/backend/convex/connectors/categories";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

export const ALL_TOOLKITS = "All toolkits";

/** Composio's categories, with every app first. */
export function CategoryMenu({
  value,
  onChange,
}: {
  value: CatalogCategory | null;
  onChange: (value: CatalogCategory | null) => void;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<Button variant="secondary" className="px-3 text-[13px]" />}>
        <IconCategoryFilled size={14} />
        Categories
        <IconChevronDown size={14} stroke={2} className="text-muted-foreground" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-72">
        <DropdownMenuRadioGroup
          value={value ?? ALL_TOOLKITS}
          onValueChange={(next) =>
            onChange(CATALOG_CATEGORIES.find((category) => category === next) ?? null)
          }
        >
          {[ALL_TOOLKITS, ...CATALOG_CATEGORIES].map((category) => (
            <DropdownMenuRadioItem key={category} value={category} closeOnClick>
              {category}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
