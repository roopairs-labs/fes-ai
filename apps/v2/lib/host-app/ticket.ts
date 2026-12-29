import type { WaitingTicket } from "./ticket-cookie";

/* The page's side of app/host-sign-in/ticket. All of these throw when our server
   can't be reached. */

const ADDRESS = "/host-sign-in/ticket";
const TIMEOUT_MS = 15_000;

/** `taken`: the ticket has been used, for the session that is there now. */
export type Offer = Omit<WaitingTicket, "ticket"> & { taken: boolean };

/** Whose ticket is waiting, if any. It stays where it is. */
export const seeOffer = async () => (await (await ask("GET")).json()) as Offer | null;

/** Takes the ticket out. Null when it's gone or too old. */
export const takeTicket = async () => ((await (await ask("POST")).json()) as { ticket: string } | null)?.ticket ?? null;

/** Forgets the ticket and whose it was. */
export const dropOffer = async () => void (await ask("DELETE"));

async function ask(method: "GET" | "POST" | "DELETE"): Promise<Response> {
  const response = await fetch(ADDRESS, { method, cache: "no-store", signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!response.ok) throw new Error(`The ticket couldn't be read (${response.status}).`);
  return response;
}
