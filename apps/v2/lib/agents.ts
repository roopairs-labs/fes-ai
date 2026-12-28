"use client";

import { useCallback, useState, useSyncExternalStore } from "react";
import { useConvexAuth, useMutation, useQuery } from "convex/react";

import { api } from "@whirl/backend/convex/_generated/api";
import type { Id } from "@whirl/backend/convex/_generated/dataModel";
import {
  builtinToolLabel,
  PERMISSION_LABELS,
  type AgentSpecInput,
  type BuiltinToolGrant,
  type ResolvedAgent,
} from "@whirl/backend/convex/agentKit/spec";
import { errorText } from "./integrations-data";
import { showToast } from "./toasts";
import { useOptionalQuery, useQueryResult } from "./use-optional-query";

/* Client bindings for agents (convex/agents.ts): the list, the mutators,
   which agent a chat runs as, and the pick for the next new chat. */

export type Agent = ResolvedAgent & { updatedAt?: number };
export type AgentInput = AgentSpecInput;

/** Starter agents (always) plus the user's own (when signed in). */
export function useAgents() {
  const { isAuthenticated } = useConvexAuth();
  const list = useQuery(api.agents.listAgents, {});
  return {
    starters: list?.starters as Agent[] | undefined,
    mine: (isAuthenticated ? list?.mine : []) as Agent[] | undefined,
    createAgent: useMutation(api.agents.createAgent),
    updateAgent: useMutation(api.agents.updateAgent),
    removeAgent: useMutation(api.agents.removeAgent),
  };
}

/** The recipe without its identity, ready to prefill a form or save. */
export function toAgentInput(agent: Agent): AgentInput {
  return {
    name: agent.name,
    description: agent.description,
    instructions: agent.instructions,
    tools: {
      builtin: [...agent.tools.builtin],
      integrations: [...agent.tools.integrations],
    },
    skills: [...agent.skills],
    permissions: { mode: agent.permissions.mode },
    trigger: { kind: agent.trigger.kind },
  };
}

/** Whether two recipes say the same. The order things were picked in doesn't count. */
export function sameAgent(a: AgentInput, b: AgentInput): boolean {
  const sameList = (one: readonly string[], other: readonly string[]) =>
    one.length === other.length && one.every((item) => other.includes(item));
  return (
    a.name === b.name &&
    (a.description ?? "") === (b.description ?? "") &&
    a.instructions === b.instructions &&
    a.permissions.mode === b.permissions.mode &&
    sameList(a.tools.builtin, b.tools.builtin) &&
    sameList(a.tools.integrations, b.tools.integrations) &&
    sameList(a.skills, b.skills)
  );
}

/** The built-in capabilities worth offering here. Searching the web and
 *  reading a page both need the search service, so while it is off that one
 *  gives an agent nothing. An agent that has it keeps it for later. */
export function offeredGrants(
  grants: readonly BuiltinToolGrant[],
  searchOn: boolean,
): BuiltinToolGrant[] {
  return grants.filter((grant) => searchOn || grant !== "web_search");
}

/** Short human labels for what an agent can reach. */
export function agentCapabilityLabels(agent: Agent, searchOn: boolean): string[] {
  return [
    ...offeredGrants(agent.tools.builtin, searchOn).map(
      (grant) => builtinToolLabel(grant, agent.permissions.mode).label,
    ),
    ...agent.tools.integrations,
    ...agent.skills.map((skill) => `${skill} skill`),
  ];
}

export function permissionLabel(mode: Agent["permissions"]["mode"]): string {
  return PERMISSION_LABELS[mode].label;
}

/* The agent picked for the next new chat. A module store, so the Agents
   page can hand a pick to the composer on the chat face. */
let nextChatAgent: string | null = null;
const listeners = new Set<() => void>();

function subscribe(onChange: () => void) {
  listeners.add(onChange);
  return () => {
    listeners.delete(onChange);
  };
}

export function setNextChatAgent(key: string | null): void {
  if (key === nextChatAgent) return;
  nextChatAgent = key;
  for (const listener of listeners) listener();
}

export function useNextChatAgent(): string | null {
  return useSyncExternalStore(
    subscribe,
    () => nextChatAgent,
    () => null,
  );
}

/**
 * The pick for the next chat, or null once its agent is gone: deleted here or
 * in another tab, or left over from whoever was signed in before. While the
 * list loads the pick stands; the server checks it again on send.
 */
export function currentPick(
  pick: string | null,
  agents: readonly { key: string }[] | undefined,
): string | null {
  if (!agents) return pick;
  return agents.some((agent) => agent.key === pick) ? pick : null;
}

/**
 * Which agent the composer is set to. In a chat it is the chat's own agent
 * (stored on the thread); on home it is the pick for the next new chat. A
 * chat whose agent can't be read shows none, and still runs as it: the server
 * goes by the thread.
 */
export function useChatAgent(threadId: string | null, enabled: boolean) {
  const { isAuthenticated } = useConvexAuth();
  const live = useOptionalQuery(
    api.agents.threadAgent,
    threadId && enabled && isAuthenticated
      ? { threadId: threadId as Id<"threads"> }
      : "skip",
    "Chat agent",
  );
  const pending = useNextChatAgent();
  /* Once the list fails this stops asking, so it's the picker's and the Agents
     page's own Try again that decides when to ask again. */
  const [gaveUp, setGaveUp] = useState(false);
  const { data: list, failed } = useQueryResult(
    api.agents.listAgents,
    !threadId && pending && !gaveUp ? {} : "skip",
    "Agents",
  );
  if (failed && !gaveUp) setGaveUp(true);
  const setThreadAgent = useMutation(api.agents.setThreadAgent);

  const setAgentKey = useCallback(
    (key: string | null) => {
      if (!threadId) {
        setNextChatAgent(key);
        return;
      }
      setThreadAgent({
        threadId: threadId as Id<"threads">,
        agentKey: key,
      }).catch((error: unknown) =>
        showToast(errorText(error, "Couldn't switch agents. Try again.")),
      );
    },
    [threadId, setThreadAgent],
  );

  return {
    agentKey: threadId
      ? (live?.key ?? null)
      : currentPick(pending, list && [...list.starters, ...list.mine]),
    setAgentKey,
  };
}
