import { createHmac, randomBytes, randomUUID } from "node:crypto";

import { api } from "@whirl/backend/convex/_generated/api";
import type { Id } from "@whirl/backend/convex/_generated/dataModel";
import { ConvexHttpClient } from "convex/browser";

import { PLATFORM_ADMIN_ID, sessionToken } from "./clerk";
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
  /** For "none": Clerk has their account, but its webhook about them never
   *  reached our backend. */
  unannounced?: boolean;
};

export type Person = {
  id: string;
  firstName: string;
  lastName: string;
  email: string;
  workspaceId: string | null;
};

export { PLATFORM_ADMIN_ID };
export const WEBHOOK_SECRET = `whsec_${randomBytes(24).toString("base64")}`;

/** Makes a new person the way production does: Clerk's webhook announces them,
 *  they ask for access, a platform admin approves it, and they join. Everyone
 *  gets an account of their own, so tests that run side by side never share
 *  data. */
export async function createPerson({
  seat = "owner",
  workspaceId,
  firstName = "Sam",
  lastName = "Rivera",
  unannounced = false,
}: NewPerson): Promise<Person> {
  if (!SEATS.includes(seat)) throw new Error(`"${seat}" is not a seat. Use ${SEATS.join(", ")}.`);
  if (seat === "platform-admin") {
    const pat = { id: PLATFORM_ADMIN_ID, firstName: "Pat", lastName: "Ito", email: "pat.ito@example.com" };
    await announce(pat);
    return { ...pat, workspaceId: null };
  }
  const email = `${firstName}.${lastName}.${randomUUID().slice(0, 8)}@example.com`.toLowerCase();
  const person = { id: idOf(email), firstName, lastName, email };
  if (unannounced && seat === "none") {
    missed.set(person.id, { person, metadata: {} });
    return { ...person, workspaceId: null };
  }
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

/** The account an address belongs to, read off the key they share. */
export const idOf = (email: string) => `user_e2e_${email.split("@")[0].split(".").at(-1)}`;

function convexAs(userId: string): ConvexHttpClient {
  const client = new ConvexHttpClient(CONVEX_URL);
  client.setAuth(sessionToken(userId));
  return client;
}

type Account = Pick<Person, "id" | "firstName" | "lastName" | "email">;

/** The accounts whose webhook got lost, as Clerk itself knows them. */
const missed = new Map<string, { person: Account; metadata: object }>();

export const privateMetadataOf = (id: string) => missed.get(id)?.metadata;

/** Clerk sends a webhook about any change to an account. */
export async function changePrivateMetadata(id: string, change: object) {
  const account = missed.get(id);
  if (!account) return;
  Object.assign(account.metadata, change);
  await announce(account.person, "user.updated");
}

const announce = (person: Account, type: "user.created" | "user.updated" = "user.created") =>
  sendClerkWebhook(type, {
    id: person.id,
    first_name: person.firstName,
    last_name: person.lastName,
    primary_email_address_id: "email",
    email_addresses: [{ id: "email", email_address: person.email, verification: { status: "verified" } }],
    updated_at: Date.now(),
  });

/** What our backend hears when someone deletes their Clerk account. */
export const deleteAccount = (id: string) => sendClerkWebhook("user.deleted", { id, object: "user", deleted: true });

/** What our backend hears about every new session. */
export const announceSession = (userId: string, sessionId: string) =>
  sendClerkWebhook("session.created", { object: "session", id: sessionId, user_id: userId, status: "active", created_at: Date.now() });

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
