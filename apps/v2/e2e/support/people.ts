import { createHmac, randomBytes, randomUUID } from "node:crypto";

import { api } from "@whirl/backend/convex/_generated/api";
import type { Id } from "@whirl/backend/convex/_generated/dataModel";
import { ConvexHttpClient } from "convex/browser";

import { sessionToken } from "./clerk";
import { CONVEX_SITE_URL, CONVEX_URL } from "./server";

const SEATS = ["owner", "admin", "member", "none", "platform-admin"] as const;

export type NewPerson = {
  /** Their role in a workspace. "none" is someone who signed up and has not
   *  been let in. "platform-admin" is our own staff: always the same person,
   *  who sees every workspace that any test makes. */
  seat?: (typeof SEATS)[number];
  /** For an admin or a member: whose team they join. A new one if left out. */
  workspaceId?: string;
  firstName?: string;
  lastName?: string;
};

export type Person = {
  id: string;
  firstName: string;
  lastName: string;
  email: string;
  workspaceId: string | null;
};

export const PLATFORM_ADMIN_ID = "user_e2e_platform_admin";
/** One of our own staff. Every test shares this person. */
export const STAFF: Person = {
  id: PLATFORM_ADMIN_ID,
  firstName: "Alex",
  lastName: "Staff",
  email: "alex.staff@example.com",
  workspaceId: null,
};
export const WEBHOOK_SECRET = `whsec_${randomBytes(24).toString("base64")}`;

/** Makes a new person the way production does: Clerk's webhook announces them,
 *  they ask for access, a platform admin approves it, and they join. Everyone gets an
 *  account of their own, so tests that run side by side never share data. */
export async function createPerson({
  seat = "owner",
  workspaceId,
  firstName = "Sam",
  lastName = "Rivera",
}: NewPerson): Promise<Person> {
  if (!SEATS.includes(seat)) throw new Error(`"${seat}" is not a seat. Use ${SEATS.join(", ")}.`);
  if (seat === "platform-admin") {
    const pat = { id: PLATFORM_ADMIN_ID, firstName: "Pat", lastName: "Ito", email: "pat.ito@example.com" };
    await announce(pat);
    return { ...pat, workspaceId: null };
  }
  const key = randomUUID().slice(0, 8);
  const person = {
    id: `user_e2e_${key}`,
    firstName,
    lastName,
    email: `${firstName}.${lastName}.${key}@example.com`.toLowerCase(),
  };
  await announce(person);
  if (seat === "none") return { ...person, workspaceId: null };

  const team = workspaceId ?? (seat === "owner" ? null : (await createPerson({})).workspaceId);
  const { requestId } = await convexAs(person.id).mutation(api.membership.access.requestAccess, {
    name: `${firstName} ${lastName}`,
  });
  const decided = await convexAs(PLATFORM_ADMIN_ID).mutation(api.membership.access.decideRequest, {
    requestId,
    decision: "approve",
    placement:
      seat === "owner"
        ? { kind: "new_workspace", name: `${lastName} Restaurants` }
        : { kind: "existing_workspace", workspaceId: team as Id<"workspaces">, role: seat },
  });
  const token = decided.inviteUrl!.split("/invite/")[1]!;
  await convexAs(person.id).mutation(api.membership.invites.accept, { token });
  return { ...person, workspaceId: decided.workspaceId };
}

function convexAs(userId: string): ConvexHttpClient {
  const client = new ConvexHttpClient(CONVEX_URL);
  client.setAuth(sessionToken(userId));
  return client;
}

const announce = (person: { id: string; firstName: string; lastName: string; email: string }) =>
  sendClerkWebhook("user.created", {
    id: person.id,
    first_name: person.firstName,
    last_name: person.lastName,
    primary_email_address_id: "email",
    email_addresses: [{ id: "email", email_address: person.email, verification: { status: "verified" } }],
    updated_at: Date.now(),
  });

/** What our backend hears when someone deletes their Clerk account. */
export const deleteAccount = (id: string) => sendClerkWebhook("user.deleted", { id, object: "user", deleted: true });

/** One of Clerk's webhooks, signed the way Svix signs it. */
async function sendClerkWebhook(type: string, data: object) {
  const now = Date.now();
  const body = JSON.stringify({ type, timestamp: now, data });
  const id = `msg_${randomUUID()}`;
  const timestamp = Math.floor(now / 1000);
  const secret = Buffer.from(WEBHOOK_SECRET.replace("whsec_", ""), "base64");
  const signature = createHmac("sha256", secret).update(`${id}.${timestamp}.${body}`).digest("base64");
  const response = await fetch(`${CONVEX_SITE_URL}/api/clerk-webhook`, {
    method: "POST",
    headers: { "svix-id": id, "svix-timestamp": String(timestamp), "svix-signature": `v1,${signature}` },
    body,
  });
  if (!response.ok) throw new Error(`The Clerk webhook answered ${response.status}: ${await response.text()}`);
}
