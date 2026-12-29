export type McpCallMetadata = Readonly<Record<string, unknown>>;

export function mcpCallParams(name: string, args: unknown, ...sources: (McpCallMetadata | undefined)[]) {
  const metadata = sources.flatMap((source) => Object.entries(source ?? {}));
  if (new Set(metadata.map(([key]) => key)).size !== metadata.length) return null;
  return {
    name,
    arguments: args ?? {},
    ...(metadata.length ? { _meta: Object.fromEntries(metadata) } : {}),
  };
}
