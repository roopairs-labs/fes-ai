/* A bound on one tool call. A directory or locator lookup that hangs used to
   hold the whole turn in Thinking; past its deadline the model gets a note
   to answer from what it already has (completed results stay on screen) and
   the turn moves on. The slow call is left to finish or fail on its own; its
   card settles when it does, or is swept at turn end. */
export const TOOL_DEADLINE_MESSAGE =
  "This lookup took too long and was skipped. Don't call it again this turn. Answer with what you have: use results already found, say plainly that this source didn't respond, and give the manufacturer's official service contact as the fallback.";

type Executable = { execute?: (...args: never[]) => unknown };

export function withToolDeadline<T extends Executable>(tool: T, { ms }: { ms: number }): T {
  const execute = tool.execute;
  if (!execute) return tool;
  return {
    ...tool,
    execute: (...args: Parameters<NonNullable<T["execute"]>>) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const deadline = new Promise<string>((resolve) => {
        timer = setTimeout(() => resolve(TOOL_DEADLINE_MESSAGE), ms);
      });
      const run = Promise.resolve((execute as (...a: unknown[]) => unknown)(...args));
      return Promise.race([run, deadline]).finally(() => clearTimeout(timer));
    },
  } as T;
}

export function withToolDeadlines<T extends Record<string, Executable>>(
  tools: T,
  ms: number,
): T {
  return Object.fromEntries(
    Object.entries(tools).map(([name, tool]) => [name, withToolDeadline(tool, { ms })]),
  ) as T;
}
