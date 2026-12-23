/* An agent is a saved recipe, stored as plain data so it can move to another
   runtime later: a name, what it is for, how it should behave, which tools
   and skills it may use, whether it may take actions, and what starts it.
   Nothing in here touches Convex or the AI SDK, so the browser can import
   it for labels and the tests can exercise it directly. */

export const AGENT_SPEC_VERSION = 1;

/** Built-in capabilities an agent can be granted, by stable id. */
export const BUILTIN_TOOL_GRANTS = [
  "fes_directory",
  "manufacturer_locator",
  "web_search",
  "documents",
] as const;

export type BuiltinToolGrant = (typeof BUILTIN_TOOL_GRANTS)[number];

export const BUILTIN_TOOL_LABELS: Record<
  BuiltinToolGrant,
  { label: string; description: string }
> = {
  fes_directory: {
    label: "FES Directory",
    description: "Search Service Companies, coverage, brands and comparisons.",
  },
  manufacturer_locator: {
    label: "Manufacturer locators",
    description: "Check public manufacturer service and parts locator pages.",
  },
  web_search: {
    label: "Web search",
    description: "Read web pages, and search the web when search is on.",
  },
  documents: {
    label: "Documents",
    description: "Write and edit documents in the chat.",
  },
};

export type AgentPermissionMode = "read_only" | "ask_before_actions";

/** A capability's label as it applies under a permission mode. A read-only
 *  agent can read documents already in the chat but never write them, so
 *  its documents grant says so. */
export function builtinToolLabel(
  grant: BuiltinToolGrant,
  mode: AgentPermissionMode,
): { label: string; description: string } {
  if (grant === "documents" && mode === "read_only") {
    return {
      label: "Documents (read only)",
      description:
        "Reads documents already in the chat. Writing and editing them needs an agent that can take actions.",
    };
  }
  return BUILTIN_TOOL_LABELS[grant];
}

export const PERMISSION_LABELS: Record<
  AgentPermissionMode,
  { label: string; description: string }
> = {
  read_only: {
    label: "Read-only",
    description:
      "Looks things up and reads documents. Never creates, sends or changes anything, including documents.",
  },
  ask_before_actions: {
    label: "Can take actions, asks first",
    description:
      "Each action, like creating a work order or sending an email, waits for you to approve it in the chat.",
  },
};

/** What starts the agent. Only chat runs today; text message is reserved. */
export type AgentTriggerKind = "chat" | "text_message";

export const TRIGGER_LABELS: Record<
  AgentTriggerKind,
  { label: string; available: boolean }
> = {
  chat: { label: "Chat", available: true },
  text_message: { label: "Text message (coming soon)", available: false },
};

/** The portable recipe. Integrations and skills are referenced by name so
 *  the same recipe means the same thing in another runtime. */
export type AgentSpec = {
  version: number;
  name: string;
  description?: string;
  instructions: string;
  tools: {
    builtin: BuiltinToolGrant[];
    /** Connected integrations (MCP servers and connectors), by name. */
    integrations: string[];
  };
  /** Installed or custom skills to load up front, by name. */
  skills: string[];
  permissions: { mode: AgentPermissionMode };
  trigger: { kind: AgentTriggerKind };
};

/** An agent as the runtime and the client see it: the recipe plus where it
 *  came from. `key` is a starter key ("starter:...") or a saved row id. */
export type ResolvedAgent = AgentSpec & {
  key: string;
  source: "starter" | "user";
};

export const AGENT_LIMITS = {
  perUser: 20,
  name: 60,
  description: 240,
  instructions: 20_000,
  integrations: 20,
  skills: 10,
  itemName: 80,
} as const;

export const STARTER_KEY_PREFIX = "starter:";

export function isStarterKey(key: string): boolean {
  return key.startsWith(STARTER_KEY_PREFIX);
}

export class AgentSpecError extends Error {}

function uniqueNames(values: readonly string[], cap: number, what: string) {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of values) {
    const name = raw.trim().slice(0, AGENT_LIMITS.itemName);
    const folded = name.toLowerCase();
    if (!name || seen.has(folded)) continue;
    seen.add(folded);
    out.push(name);
  }
  if (out.length > cap) {
    throw new AgentSpecError(`An agent can use up to ${cap} ${what}.`);
  }
  return out;
}

export type AgentSpecInput = {
  name: string;
  description?: string;
  instructions: string;
  tools: { builtin: BuiltinToolGrant[]; integrations: string[] };
  skills: string[];
  permissions: { mode: AgentPermissionMode };
  trigger: { kind: AgentTriggerKind };
};

/** Trim, cap and check a recipe before it is saved. Throws AgentSpecError
 *  with a message that can go straight to the user. */
export function normalizeAgentSpec(input: AgentSpecInput): AgentSpec {
  const name = input.name.trim().slice(0, AGENT_LIMITS.name);
  if (!name) throw new AgentSpecError("Give the agent a name.");
  const description =
    input.description?.trim().slice(0, AGENT_LIMITS.description) || undefined;
  const instructions = input.instructions.trim();
  if (!instructions) {
    throw new AgentSpecError("Write the agent's instructions first.");
  }
  if (instructions.length > AGENT_LIMITS.instructions) {
    throw new AgentSpecError(
      `Keep the instructions under ${AGENT_LIMITS.instructions.toLocaleString("en-US")} characters.`,
    );
  }
  const builtin: BuiltinToolGrant[] = [];
  // Checked again at runtime: saved data and other runtimes may not have
  // gone through the type system.
  for (const grant of input.tools.builtin as readonly string[]) {
    if (!(BUILTIN_TOOL_GRANTS as readonly string[]).includes(grant)) {
      throw new AgentSpecError(`Unknown tool "${grant}".`);
    }
    if (!builtin.includes(grant as BuiltinToolGrant)) {
      builtin.push(grant as BuiltinToolGrant);
    }
  }
  if (input.trigger.kind !== "chat") {
    throw new AgentSpecError(
      "Text message triggers are coming soon. Use chat for now.",
    );
  }
  return {
    version: AGENT_SPEC_VERSION,
    name,
    ...(description ? { description } : {}),
    instructions,
    tools: {
      builtin,
      integrations: uniqueNames(
        input.tools.integrations,
        AGENT_LIMITS.integrations,
        "integrations",
      ),
    },
    skills: uniqueNames(input.skills, AGENT_LIMITS.skills, "skills"),
    permissions: { mode: input.permissions.mode },
    trigger: { kind: "chat" },
  };
}
