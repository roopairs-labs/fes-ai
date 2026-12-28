"use client";

import { useMemo } from "react";
import { api } from "@whirl/backend/convex/_generated/api";

import { useAgentAccess } from "@/lib/agent-access";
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

export type MentionTargets = { targets: MentionTarget[]; loaded: boolean };

/**
 * What the user can tag in a chat: every app and server they connected on the
 * Integrations page that works right now. Empty while signed out or still
 * loading, in a locked chat, which can't use any of them, and while a
 * workspace admin has Integrations turned off for them. With an agent, only
 * the ones it may use.
 */
export function useMentionableIntegrations(isLocked: boolean, agentKey: string | null = null): MentionTarget[] {
  const { targets } = useMentionableIntegrationsResult(isLocked);
  const { app: mayUse } = useAgentAccess(agentKey);
  return useMemo(() => targets.filter(({ name }) => mayUse(name)), [targets, mayUse]);
}

/** The whole list, telling an empty one apart from one still loading. */
export function useMentionableIntegrationsResult(isLocked: boolean): MentionTargets {
  const region = "mentionable integrations";
  const servers = useMemberQuery(api.mcpServers.listServers, {}, region);
  const overview = useMemberQuery(api.connectors.overview.overview, {}, region);
  const installed = useMemberQuery(api.integrationStore.listInstalled, {}, region);
  const off = useTurnedOff("integrations");
  const targets = useMemo(
    () =>
      isLocked || off ? [] : mentionTargets({ overview, installed: installed ?? null, servers }),
    [isLocked, off, overview, installed, servers],
  );
  const loaded = isLocked || off || Boolean(overview && installed && servers);
  return { targets, loaded };
}
