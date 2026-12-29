"use client";

import { useMemo } from "react";
import { api } from "@whirl/backend/convex/_generated/api";

import { mentionTargets } from "@/lib/integration-list";
import type { PlanLocks } from "@/lib/plan-locks";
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

export type MentionTargets = { targets: MentionTarget[]; loaded: boolean };

/**
 * What the user can tag in a chat: every app and server they connected on the
 * Integrations page that works right now. Empty while signed out or still
 * loading, in a locked chat, which can't use any of them, and while a
 * workspace admin has Integrations turned off for them.
 */
export function useMentionableIntegrations(
  isLocked: boolean,
  locks?: Pick<PlanLocks, "connectedApps" | "customServers">,
): MentionTarget[] {
  return useMentionableIntegrationsResult(isLocked, locks).targets;
}

/** The same list, telling an empty one apart from one still loading. */
export function useMentionableIntegrationsResult(
  isLocked: boolean,
  locks?: Pick<PlanLocks, "connectedApps" | "customServers">,
): MentionTargets {
  const region = "mentionable integrations";
  const servers = useMemberQuery(api.mcpServers.listServers, {}, region);
  const overview = useMemberQuery(api.connectors.overview.overview, {}, region);
  const installed = useMemberQuery(api.integrationStore.listInstalled, {}, region);
  const off = useTurnedOff("integrations");
  const targets = useMemo(
    () =>
      isLocked || off ? [] : mentionTargets({ overview, installed: installed ?? null, servers }, locks),
    [isLocked, off, overview, installed, servers, locks],
  );
  /* Turned off, the apps aren't known, so an edit leaves the saved ones. */
  const loaded = isLocked || (!off && Boolean(overview && installed && servers));
  return { targets, loaded };
}
