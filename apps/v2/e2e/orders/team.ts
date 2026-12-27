import type { Id } from "@whirl/backend/convex/_generated/dataModel";
import { ConvexHttpClient } from "convex/browser";

import type { Person } from "../support/people";
import { CONVEX_URL, OUTSIDE_URL } from "../support/server";

/** The server as this person sees it, for what a colleague does meanwhile. */
export async function actAs({ id }: Person): Promise<ConvexHttpClient> {
  const token = await fetch(`${OUTSIDE_URL}/token?user=${id}`);
  const client = new ConvexHttpClient(CONVEX_URL);
  client.setAuth(await token.text());
  return client;
}

export function teamOf(person: Person): Id<"workspaces"> {
  return person.workspaceId as Id<"workspaces">;
}
