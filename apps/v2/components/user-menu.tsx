"use client";

import { useUser } from "@clerk/nextjs";
import Link from "next/link";
import {
  IconCreditCardFilled,
  IconDeviceDesktopFilled,
  IconLogout,
  IconMoonFilled,
  IconSettingsFilled,
  IconSunFilled,
  IconUserPlus,
} from "@tabler/icons-react";
import { useCustomer } from "autumn-js/react";

import {
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
} from "@/components/ui/dropdown-menu";
import {
  formatFreeMessagesLeft,
  formatResetsIn,
  type UsageSummary,
} from "@/lib/plan";
import { useCachedUsage } from "@/lib/usage-cache";
import { isTeamAdmin } from "@/lib/team-access";
import { useTeamMember } from "@/lib/team-context";
import { useLogOut } from "@/lib/use-log-out";
import { useTheme, type Theme } from "@/lib/theme";
import { useFreeTierStatus } from "@/lib/use-free-tier";
import { useView } from "@/lib/view";
import { FreeMessagesMeter } from "./free-messages-meter";
import { PlanBadge } from "./plan-badge";
import { UsageMeter } from "./usage-meter";

/* Compact, Cursor-ish rows: tight vertical rhythm, muted icons that
   brighten on focus (the base item styles handle the brighten). */
const ITEM = "gap-2 px-2 py-1.5";

/* Radio items reserve right padding for the absolutely-positioned check
   indicator — overriding it with px would run the label under the check. */
const RADIO_ITEM = "gap-2 py-1.5 pr-8 pl-2";

/* On the icon itself (not a descendant selector) so the item's
   focus:**:text-accent-foreground rule still wins on hover. */
const ICON = "text-muted-foreground";

function UsageBlock({ usage }: { usage: UsageSummary }) {
  return (
    <>
      <div className="flex items-center justify-between gap-4">
        <span className="text-sm font-medium">Usage</span>
        {usage.planId ? (
          <PlanBadge plan={usage.planId} className="h-3 w-auto" />
        ) : (
          <span className="text-xs text-muted-foreground">
            {usage.planName}
          </span>
        )}
      </div>
      {usage.freeMessages ? (
        <>
          <UsageMeter remainingPct={usage.remainingPct} className="mt-2" />
          <div className="mt-1.5 flex items-center justify-between gap-3 text-xs text-muted-foreground">
            <span className="truncate">
              {usage.nextResetAt
                ? `Resets in ${formatResetsIn(usage.nextResetAt)}`
                : "This period"}
            </span>
            <span className="shrink-0 font-medium whitespace-nowrap text-foreground">
              {formatFreeMessagesLeft(usage.freeMessages, { compact: true })}
            </span>
          </div>
        </>
      ) : usage.unlimited ? (
        <div className="mt-1 text-xs text-muted-foreground">
          Unlimited messages
        </div>
      ) : (
        <>
          <UsageMeter remainingPct={usage.remainingPct} className="mt-2" />
          <div className="mt-1.5 flex items-center justify-between gap-3 text-xs text-muted-foreground">
            <span className="truncate">
              {usage.nextResetAt
                ? `Resets in ${formatResetsIn(usage.nextResetAt)}`
                : "This period"}
            </span>
            <span className="shrink-0 font-medium tabular-nums whitespace-nowrap text-foreground">
              {Math.round(usage.remainingPct)}% left
            </span>
          </div>
        </>
      )}
    </>
  );
}

function MenuTop({ children }: { children: React.ReactNode }) {
  return (
    <>
      <div className="px-2 pt-1.5 pb-2">{children}</div>
      <DropdownMenuSeparator />
    </>
  );
}

/* Mounted only while the menu is open, so every open asks Autumn for fresh
   numbers. The cached summary paints meanwhile. Errored fetches (the pre-auth
   window) read as unsettled, so the cache holds instead of a false "Free".
   Unknown usage leaves the block out: billing may never answer, and the rows
   below don't need it. */
function PlanUsage() {
  const { user } = useUser();
  const { customer, isLoading, error } = useCustomer();
  const usage = useCachedUsage(user?.id, customer, isLoading || error != null);
  return (
    usage && (
      <MenuTop>
        <UsageBlock usage={usage} />
      </MenuTop>
    )
  );
}

export function UserMenuContent({
  billing = true,
}: {
  /** False on a deployment without billing: free messages, no plans. */
  billing?: boolean;
}) {
  const logOut = useLogOut();
  const { theme, setTheme } = useTheme();
  const { openSettings } = useView();
  const canInvite = isTeamAdmin(useTeamMember()?.role);
  /* Read with the menu closed, so the count is there when it opens. */
  const { data: freeTier } = useFreeTierStatus();

  return (
    /* Solid on purpose — the user menu is the one popover that stays
       opaque. Width tracks the pill it anchors to (stableContentWidth's
       fixed w-56 left a growing right-side gap on wider sidebars, since
       the popup aligns to the pill's left edge); min-w-56 is the floor
       for the collapsed rail's tiny anchor. */
    <DropdownMenuContent
      side="top"
      sideOffset={8}
      className="w-(--anchor-width) min-w-56 bg-popover p-1 backdrop-blur-none"
    >
      {billing ? (
        <PlanUsage />
      ) : (
        freeTier?.active && freeTier.dailyLimit > 0 && (
          <MenuTop>
            <FreeMessagesMeter freeTier={freeTier} />
          </MenuTop>
        )
      )}

      <DropdownMenuSub>
        <DropdownMenuSubTrigger className={ITEM}>
          <IconMoonFilled size={15} className={ICON} />
          Theme
        </DropdownMenuSubTrigger>
        <DropdownMenuSubContent className="p-1">
          <DropdownMenuRadioGroup
            value={theme}
            onValueChange={(value) => setTheme(value as Theme)}
          >
            <DropdownMenuRadioItem value="light" className={RADIO_ITEM}>
              <IconSunFilled size={15} className={ICON} />
              Light
            </DropdownMenuRadioItem>
            <DropdownMenuRadioItem value="dark" className={RADIO_ITEM}>
              <IconMoonFilled size={15} className={ICON} />
              Dark
            </DropdownMenuRadioItem>
            <DropdownMenuRadioItem value="system" className={RADIO_ITEM}>
              <IconDeviceDesktopFilled size={15} className={ICON} />
              System
            </DropdownMenuRadioItem>
          </DropdownMenuRadioGroup>
        </DropdownMenuSubContent>
      </DropdownMenuSub>

      {billing && (
        <DropdownMenuItem render={<Link href="/pricing" />} className={ITEM}>
          <IconCreditCardFilled size={15} className={ICON} />
          Plans & pricing
        </DropdownMenuItem>
      )}
      <DropdownMenuItem className={ITEM} onClick={() => openSettings()}>
        <IconSettingsFilled size={15} className={ICON} />
        Settings
      </DropdownMenuItem>
      {canInvite && (
        <DropdownMenuItem
          className={ITEM}
          onClick={() => openSettings("members")}
        >
          <IconUserPlus size={15} className={ICON} />
          Invite people
        </DropdownMenuItem>
      )}

      <DropdownMenuSeparator />

      <DropdownMenuItem className={ITEM} onClick={logOut}>
        <IconLogout size={15} className={ICON} />
        Log out
      </DropdownMenuItem>
    </DropdownMenuContent>
  );
}
