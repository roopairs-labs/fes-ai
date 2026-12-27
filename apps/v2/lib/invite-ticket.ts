const TIMEOUT_MS = 8_000;

/** Asks our server for a ticket that stands in for the 6-digit code (see
 *  app/invite/ticket/route.ts). Null when there is none, for any reason: the
 *  code still works, so nobody has to be told. */
export async function requestInviteTicket(token: string): Promise<string | null> {
  try {
    const response = await fetch("/invite/ticket", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const { ticket } = (await response.json()) as { ticket?: string | null };
    return ticket ?? null;
  } catch {
    return null;
  }
}
