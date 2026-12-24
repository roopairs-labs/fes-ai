import type { Tool } from "ai";

/* Re-checks access right before every tool call in a turn: MCP and
   connector actions, paid lookups, everything with a server-side body. A
   scheduled turn can outlive the seat it started with. Once the check
   fails, no tool body runs, onDenied fires once (the stream aborts the
   model request so no further step is billed), and each call gets a short
   result instead of a raw error in the stream. A check that throws counts
   as denied. */

export const ACCESS_ENDED_TOOL_RESULT =
  "Access to FES AI has ended for this user. Do not call any more tools.";

export function guardToolsWithAccess<T extends Record<string, Tool>>(
  tools: T,
  {
    check,
    onDenied,
  }: {
    check: () => Promise<boolean>;
    onDenied: () => void | Promise<void>;
  },
): T {
  let denied = false;
  const deny = async () => {
    if (denied) return;
    denied = true;
    await onDenied();
  };
  const allowed = async () => {
    if (denied) return false;
    try {
      if (await check()) return true;
    } catch {
      // Fail closed.
    }
    await deny();
    return false;
  };

  const guarded: Record<string, Tool> = {};
  for (const [name, tool] of Object.entries(tools)) {
    const execute = tool.execute;
    if (!execute) {
      guarded[name] = tool;
      continue;
    }
    guarded[name] = {
      ...tool,
      execute: async (input: unknown, options: unknown) => {
        // A concurrent check may have ended the turn while this one was pending.
        if (!(await allowed()) || denied) return ACCESS_ENDED_TOOL_RESULT;
        return await (execute as (input: unknown, options: unknown) => unknown)(input, options);
      },
    } as Tool;
  }
  return guarded as T;
}
