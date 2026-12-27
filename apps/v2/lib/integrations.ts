"use client";

import { useMemo } from "react";
import { api } from "@whirl/backend/convex/_generated/api";

import { mentionTargets } from "@/lib/integration-list";
import { useMemberQuery } from "@/lib/use-member-query";
import { useTurnedOff } from "@/lib/workspace-modules";

/** Something the user can @mention from the composer's plus menu. */
export type MentionTarget = {
  serverId: string;
  name: string;
  logoUrl: string | null;
  iconSvg?: string;
  /** The color behind a logo that has no background of its own. */
  tile?: string;
};

/**
 * What the user can tag in a chat: every app and server they connected on the
 * Integrations page that works right now. Empty while signed out or still
 * loading, in a locked chat, which can't use any of them, and while a
 * workspace admin has Integrations turned off for them.
 */
export function useMentionableIntegrations(isLocked: boolean): MentionTarget[] {
  const region = "mentionable integrations";
  const servers = useMemberQuery(api.mcpServers.listServers, {}, region);
  const overview = useMemberQuery(api.connectors.overview.overview, {}, region);
  const installed = useMemberQuery(api.integrationStore.listInstalled, {}, region);
  const off = useTurnedOff("integrations");
  return useMemo(
    () =>
      isLocked || off ? [] : mentionTargets({ overview, installed: installed ?? null, servers }),
    [isLocked, off, overview, installed, servers],
  );
}
