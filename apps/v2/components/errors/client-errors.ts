/* Shared by the region boundaries and the route error pages. */

const CHUNK_PATTERNS = [
  /ChunkLoadError/i,
  /Loading chunk [\w-]+ failed/i,
  /Loading CSS chunk/i,
  /Failed to fetch dynamically imported module/i,
  /error loading dynamically imported module/i,
  /Importing a module script failed/i,
];

/** A lazy chunk that is gone (usually a redeploy): only a reload fixes it. */
export function isChunkLoadError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const text = `${error.name} ${error.message}`;
  return CHUNK_PATTERNS.some((pattern) => pattern.test(text));
}

export function reportClientError(
  error: unknown,
  context: { region: string; componentStack?: string; digest?: string },
) {
  console.error("client_region_error", {
    region: context.region,
    message: error instanceof Error ? error.message : String(error),
    ...(context.digest ? { digest: context.digest } : {}),
    ...(context.componentStack ? { componentStack: context.componentStack } : {}),
  });
}
