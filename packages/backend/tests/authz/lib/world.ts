import type { Id, TableNames } from "../../../convex/_generated/dataModel";
import { hashInviteToken } from "../../../convex/membership/invites";
import schema from "../../../convex/schema";
import { emailOf, PEOPLE, type Backend, type PersonName } from "./backend";

/* The fixture every authz test starts from.

   By hand: the workspaces and the seats, request and invite that define
   each person in PEOPLE.

   From the schema: one row in every other table, owned by the victim (an
   active member of Acme) wherever the table names an owner, with a marker
   in every string field. A probe that returns or prints a marker has read a
   row its caller was never given. Rows are built from the validators in
   convex/schema.ts, so a new table or field is covered without touching
   this file. By default a row has its required fields only; `full` fills
   the optional ones too (a locked chat with a share link, a file with its
   extracted text), which reaches different code. */

const SENTINEL = "authz-sentinel:";
export const INVITE_TOKEN = "authz-open-invite-token";

/** String fields that name a person. The victim's subject goes in them. */
const PERSON_FIELDS = new Set([
  "userId",
  "owner",
  "customerId",
  "ownerUserId",
  "createdBy",
  "requestedBy",
  "invitedBy",
  "adminUserId",
  "subject",
]);

/** Seeded by hand below, with the meaning each person needs. */
const HAND_SEEDED = new Set([
  "workspaces",
  "memberships",
  "accessRequests",
  "invites",
  "clerkUsers",
  "clerkWebhookEvents",
]);

type FieldJson = { fieldType: ValidatorJson; optional: boolean };
export type ValidatorJson =
  | { type: "null" | "number" | "bigint" | "boolean" | "string" | "bytes" | "any" }
  | { type: "literal"; value: unknown }
  | { type: "id"; tableName: string }
  | { type: "array"; value: ValidatorJson }
  | { type: "record"; keys: ValidatorJson; values: FieldJson }
  | { type: "object"; value: Record<string, FieldJson> }
  | { type: "union"; value: ValidatorJson[] };

export type World = {
  acme: Id<"workspaces">;
  beta: Id<"workspaces">;
  roopairs: Id<"workspaces">;
  seats: Record<
    "member" | "admin" | "owner" | "victim" | "removed" | "outsider" | "staff",
    Id<"memberships">
  >;
  /** PEOPLE.pending's undecided access request. */
  request: Id<"accessRequests">;
  /** The open invite to Acme addressed to PEOPLE.invited. Its token is INVITE_TOKEN. */
  invite: Id<"invites">;
  /** One seeded row id per table: the victim's row, or Acme's. */
  rows: Record<string, string>;
};

const NOW = () => Date.now();
const HOUR = 60 * 60 * 1000;

function tableJson(table: string): ValidatorJson {
  const tables = schema.tables as unknown as Record<string, { validator: { json: ValidatorJson } }>;
  const definition = tables[table];
  if (!definition) throw new Error(`authz world: no table "${table}" in the schema`);
  return definition.validator.json;
}

/** Tables a value of this shape must point at (required ids only). */
function requiredTables(json: ValidatorJson, out = new Set<string>()): Set<string> {
  if (json.type === "id") out.add(json.tableName);
  else if (json.type === "array") requiredTables(json.value, out);
  else if (json.type === "union") requiredTables(json.value[0]!, out);
  else if (json.type === "object") {
    for (const field of Object.values(json.value)) {
      if (!field.optional) requiredTables(field.fieldType, out);
    }
  }
  return out;
}

export async function seedWorld(t: Backend, { full = false } = {}): Promise<World> {
  const inviteHash = await hashInviteToken(INVITE_TOKEN);
  return await t.run(async (ctx) => {
    const now = NOW();
    const acme = await ctx.db.insert("workspaces", {
      name: "Acme HVAC",
      ownerUserId: PEOPLE.owner.subject,
      createdAt: now,
      kind: "company",
    });
    const beta = await ctx.db.insert("workspaces", {
      name: "Beta Refrigeration",
      ownerUserId: PEOPLE.outsider.subject,
      createdAt: now,
      kind: "company",
    });
    const roopairs = await ctx.db.insert("workspaces", {
      name: "Roopairs",
      ownerUserId: PEOPLE.platformAdmin.subject,
      createdAt: now,
      kind: "platform",
    });

    const seat = async (
      person: PersonName,
      workspaceId: Id<"workspaces">,
      role: "owner" | "admin" | "member",
      status: "active" | "removed",
    ) =>
      await ctx.db.insert("memberships", {
        workspaceId,
        userId: PEOPLE[person].subject,
        email: emailOf(person),
        name: person,
        role,
        status,
        createdAt: now,
        updatedAt: now,
      });
    const seats = {
      owner: await seat("owner", acme, "owner", "active"),
      admin: await seat("admin", acme, "admin", "active"),
      member: await seat("member", acme, "member", "active"),
      victim: await seat("victim", acme, "member", "active"),
      removed: await seat("removed", acme, "member", "removed"),
      outsider: await seat("outsider", beta, "owner", "active"),
      staff: await seat("staff", roopairs, "member", "active"),
    };

    // The Clerk webhook mirror: everyone has a verified primary email.
    for (const person of Object.keys(PEOPLE) as PersonName[]) {
      await ctx.db.insert("clerkUsers", {
        subject: PEOPLE[person].subject,
        primaryEmail: emailOf(person),
        primaryEmailVerified: true,
        name: person,
        eventAt: now,
        updatedAt: now,
      });
    }

    const request = await ctx.db.insert("accessRequests", {
      email: emailOf("pending"),
      name: "Pending Person",
      company: "Gamma Mechanical",
      userId: PEOPLE.pending.subject,
      status: "pending",
      createdAt: now,
    });
    const invite = await ctx.db.insert("invites", {
      workspaceId: acme,
      email: emailOf("invited"),
      role: "member",
      tokenHash: inviteHash,
      invitedBy: PEOPLE.admin.subject,
      expiresAt: now + 24 * HOUR,
      createdAt: now,
    });

    const rows: Record<string, string> = { workspaces: acme };
    const building = new Set<string>();

    /** False for an optional id that would need a row still being built. */
    const reachable = (json: ValidatorJson, seen = new Set<string>()): boolean =>
      [...requiredTables(json)].every((table) => {
        if (building.has(table)) return false;
        if (rows[table] || seen.has(table) || !(table in schema.tables)) return true;
        return reachable(tableJson(table), new Set([...seen, table]));
      });

    const valueFor = async (json: ValidatorJson, table: string, path: string): Promise<unknown> => {
      const field = path.split(".").pop()!;
      switch (json.type) {
        case "null":
          return null;
        case "boolean":
          return false;
        case "bigint":
          return 1n;
        case "bytes":
          return new ArrayBuffer(8);
        case "number":
          if (/expires|until/i.test(field)) return now + HOUR;
          if (/At$|^day$|time/i.test(field)) return now;
          return 1;
        case "string":
        case "any":
          return PERSON_FIELDS.has(field)
            ? PEOPLE.victim.subject
            : `${SENTINEL}${table}.${path}`;
        case "literal":
          return json.value;
        case "id":
          if (json.tableName === "_storage") {
            return await ctx.storage.store(
              new Blob([`${SENTINEL}_storage.${table}.${path}`], { type: "text/plain" }),
            );
          }
          if (json.tableName === "workspaces") return acme;
          return await rowFor(json.tableName);
        case "array":
          return [await valueFor(json.value, table, path)];
        case "record":
          return {};
        case "union":
          return await valueFor(json.value[0]!, table, path);
        case "object": {
          const out: Record<string, unknown> = {};
          for (const [name, spec] of Object.entries(json.value)) {
            if (spec.optional && !(full && reachable(spec.fieldType))) continue;
            out[name] = await valueFor(spec.fieldType, table, path ? `${path}.${name}` : name);
          }
          return out;
        }
      }
    };

    const rowFor = async (table: string): Promise<string> => {
      const existing = rows[table];
      if (existing) return existing;
      if (building.has(table)) {
        throw new Error(`authz world: required-id cycle through "${table}"`);
      }
      building.add(table);
      const doc = (await valueFor(tableJson(table), table, "")) as Record<string, unknown>;
      const id = await ctx.db.insert(table as TableNames, doc as never);
      building.delete(table);
      rows[table] = id;
      return id;
    };

    const tables = Object.keys(schema.tables)
      .filter((table) => !HAND_SEEDED.has(table))
      .sort((a, b) => requiredTables(tableJson(a)).size - requiredTables(tableJson(b)).size);
    for (const table of tables) await rowFor(table);

    rows.memberships = seats.victim;
    rows.accessRequests = request;
    rows.invites = invite;
    return { acme, beta, roopairs, seats, request, invite, rows };
  });
}

/** Every marker in a value (or an error's text), as "table.field". */
export function markersIn(value: unknown, found = new Set<string>()): Set<string> {
  if (typeof value === "string") {
    let from = value.indexOf(SENTINEL);
    while (from >= 0) {
      const rest = value.slice(from + SENTINEL.length);
      found.add(rest.match(/^[\w.]+/)?.[0] ?? "?");
      from = value.indexOf(SENTINEL, from + SENTINEL.length);
    }
  } else if (Array.isArray(value)) {
    for (const item of value) markersIn(item, found);
  } else if (value && typeof value === "object") {
    for (const [key, item] of Object.entries(value)) {
      markersIn(key, found);
      markersIn(item, found);
    }
  }
  return found;
}

/** Every table's rows as stable text, keyed by id, to see what a call changed. */
export async function snapshot(t: Backend): Promise<Map<string, string>> {
  const entries = await t.run(async (ctx) => {
    const out: Array<[string, string]> = [];
    for (const table of Object.keys(schema.tables)) {
      for (const row of await ctx.db.query(table as TableNames).collect()) {
        out.push([`${table}/${row._id}`, stable(row)]);
      }
    }
    for (const row of await ctx.db.system.query("_storage").collect()) {
      out.push([`_storage/${row._id}`, row.sha256]);
    }
    for (const row of await ctx.db.system.query("_scheduled_functions").collect()) {
      out.push([`_scheduled_functions/${row._id}`, row.name]);
    }
    return out;
  });
  return new Map(entries);
}

function stable(value: unknown): string {
  return JSON.stringify(value, (_key, item) => {
    if (typeof item === "bigint") return `${item}n`;
    if (item instanceof ArrayBuffer) return `bytes:${item.byteLength}`;
    if (item && typeof item === "object" && !Array.isArray(item)) {
      return Object.fromEntries(Object.entries(item).sort(([a], [b]) => a.localeCompare(b)));
    }
    return item;
  });
}

/**
 * What differs between two snapshots, one line per table and kind:
 * "table: changed" and "table: removed" for rows that existed before (every
 * one of them was seeded), "table: added" for new rows, and
 * "table: added (names the victim)" when a new row carries the victim's
 * subject or the id of one of their rows. The workspace's own id does not
 * count: every coworker's rows carry it.
 */
export function changes(
  before: Map<string, string>,
  after: Map<string, string>,
  world?: World,
): string[] {
  const victimKeys = world
    ? [PEOPLE.victim.subject, ...Object.values(world.rows).filter((id) => id !== world.acme)]
    : [];
  const out = new Set<string>();
  for (const [key, text] of after) {
    const table = key.split("/")[0]!;
    if (!before.has(key)) {
      const namesVictim = victimKeys.some((value) => text.includes(`"${value}"`));
      out.add(namesVictim ? `${table}: added (names the victim)` : `${table}: added`);
    } else if (before.get(key) !== text) {
      out.add(`${table}: changed`);
    }
  }
  for (const key of before.keys()) {
    if (!after.has(key)) out.add(`${key.split("/")[0]!}: removed`);
  }
  return [...out].sort();
}
