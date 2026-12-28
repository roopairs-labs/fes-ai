"use client";

import { useCallback, useMemo } from "react";
import { api } from "@whirl/backend/convex/_generated/api";

import { useMemberQuery } from "./use-member-query";

/** Says whether this agent may use an app or a skill, by its name. That's how
 *  an agent lists them, and what the server goes by (agentKit/policy.ts
 *  filterServersForAgent and filterSkillsForAgent). Without an agent, or until
 *  it has loaded, everything counts. */
export function useAgentAccess(agentKey: string | null) {
  const agents = useMemberQuery(api.agents.listAgents, agentKey ? {} : "skip", "agent access");
  const agent = useMemo(() => {
    const all = agents ? [...agents.starters, ...agents.mine] : [];
    const found = all.find(({ key }) => key === agentKey);
    return found && { apps: found.tools.integrations.map(plain), skills: found.skills.map(plain) };
  }, [agents, agentKey]);
  const app = useCallback((name: string) => !agent || agent.apps.includes(plain(name)), [agent]);
  const skill = useCallback((name: string) => !agent || agent.skills.includes(plain(name)), [agent]);
  return { app, skill };
}

const plain = (name: string) => name.trim().toLowerCase();
