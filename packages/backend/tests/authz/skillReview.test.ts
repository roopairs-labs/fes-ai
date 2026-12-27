import { describe, expect, test } from "bun:test";
import { convexTest } from "convex-test";

import { api } from "../../convex/_generated/api";
import type { Doc, Id } from "../../convex/_generated/dataModel";
import schema from "../../convex/schema";
import {
  as,
  cancelScheduled,
  newBackend,
  PEOPLE,
  useAuthzEnv,
  type Backend,
  type PersonName,
} from "./lib/backend";
import { seedWorld } from "./lib/world";

/* The console's review of submitted skills. An approval is about one version
   of a skill, everyone's submissions reach the reviewer, and the people who
   installed a skill see only what an admin approved. */

const FORM = { name: "Refrigerant math", author: "Acme", instructions: "Show your work." };
const PER_PERSON = 10;

/** The largest skill the form takes: three-byte characters up to every limit. */
const wide = (length: number) => "界".repeat(length);
const LARGEST = {
  name: wide(60),
  author: wide(60),
  description: wide(240),
  iconSvg: `<svg>${wide(31_995)}`,
  instructions: wide(100_000),
};

/** A skill already on file, last saved long before anything the test does. */
async function addSkill(
  t: Backend,
  author: PersonName,
  status: NonNullable<Doc<"skills">["status"]>,
  fields: Partial<Doc<"skills">> = {},
): Promise<Id<"skills">> {
  return await t.run((ctx) =>
    ctx.db.insert("skills", {
      ...FORM,
      userId: PEOPLE[author].subject,
      enabled: status !== "denied",
      status,
      createdAt: 1,
      updatedAt: 1,
      ...fields,
    }),
  );
}

/** A logo `person` uploaded and hasn't used yet. */
async function uploadLogo(t: Backend, person: PersonName): Promise<Id<"_storage">> {
  return await t.run(async (ctx) => {
    const storageId = await ctx.storage.store(new Blob(["logo"], { type: "image/png" }));
    await ctx.db.insert("uploads", {
      storageId,
      userId: PEOPLE[person].subject,
      claimedAt: Date.now(),
    });
    return storageId;
  });
}

const skillRow = (t: Backend, id: Id<"skills">) => t.run((ctx) => ctx.db.get(id));

/** Opens a request the way the console does. */
async function open(t: Backend, id: Id<"skills">) {
  const request = await as(t, "staff").query(api.skills.getRequest, { id });
  if (!request) throw new Error("No such request");
  return request;
}

/** Opens a request and decides on the version it shows. */
async function review(t: Backend, id: Id<"skills">, decision: "approve" | "deny") {
  const { updatedAt } = await open(t, id);
  const note = decision === "deny" ? "Too vague" : undefined;
  await as(t, "staff").mutation(api.skills.reviewRequest, { id, decision, note, updatedAt });
  await cancelScheduled(t);
}

describe("reviewing skills (invite_only)", () => {
  useAuthzEnv("invite_only");

  async function setup() {
    const t = newBackend();
    await seedWorld(t);
    return t;
  }

  test("an approval counts only for the version the reviewer opened", async () => {
    const t = await setup();
    const id = await addSkill(t, "member", "pending");
    const { updatedAt } = await open(t, id);
    await as(t, "member").mutation(api.skills.update, { ...FORM, id, instructions: "A later version." });

    const approved = as(t, "staff").mutation(api.skills.reviewRequest, {
      id,
      decision: "approve",
      updatedAt,
    });
    await expect(approved).rejects.toMatchObject({
      data: {
        code: "SKILL_CHANGED",
        message:
          "This skill changed after you opened it. Reload the page and read it again, then decide.",
      },
    });
    expect((await skillRow(t, id))?.status).toBe("pending");

    await review(t, id, "approve");
    expect(await skillRow(t, id)).toMatchObject({ status: "approved", instructions: "A later version." });
  });

  test("a denial goes through whatever version the reviewer opened", async () => {
    const t = await setup();
    const note = "Too vague";
    for (const opened of [{ updatedAt: 1 }, {}]) {
      const id = await addSkill(t, "member", "pending");
      await as(t, "member").mutation(api.skills.update, { ...FORM, id, instructions: "A later version." });
      await as(t, "staff").mutation(api.skills.reviewRequest, { id, decision: "deny", note, ...opened });
      expect(await skillRow(t, id)).toMatchObject({ status: "denied", reviewNote: note });
    }
  });

  test("a console page that doesn't say which version it showed is told to reload", async () => {
    const t = await setup();
    const id = await addSkill(t, "member", "pending");
    const decided = as(t, "staff").mutation(api.skills.reviewRequest, { id, decision: "approve" });
    await expect(decided).rejects.toMatchObject({
      data: {
        code: "PAGE_OUTDATED",
        message: "This page is out of date. Reload it, read the skill again, then decide.",
      },
    });
    expect((await skillRow(t, id))?.status).toBe("pending");
  });

  test("a decision that can't be made says why", async () => {
    const t = await setup();
    const id = await addSkill(t, "member", "pending");
    const decide = (decision: "approve" | "deny", note?: string) =>
      as(t, "staff").mutation(api.skills.reviewRequest, { id, decision, note, updatedAt: 1 });

    for (const note of [undefined, "  "]) {
      await expect(decide("deny", note)).rejects.toMatchObject({
        data: { code: "REASON_MISSING", message: "Give a reason for the denial." },
      });
    }
    await decide("deny", "Too vague");
    await expect(decide("approve")).rejects.toMatchObject({
      data: { code: "ALREADY_REVIEWED", message: "This request has already been reviewed." },
    });
    await as(t, "member").mutation(api.skills.remove, { id });
    await expect(decide("approve")).rejects.toMatchObject({
      data: {
        code: "REQUEST_GONE",
        message: "This skill was deleted, so there is nothing to review.",
      },
    });
  });

  test("one person can have ten skills waiting, new and edited together", async () => {
    const t = await setup();
    const logoId = await uploadLogo(t, "member");
    const submit = () => as(t, "member").mutation(api.skills.create, { ...FORM, logoId });
    const edit = (id: Id<"skills">) => as(t, "member").mutation(api.skills.update, { ...FORM, id });
    const full = {
      data: {
        code: "PENDING_SKILL_LIMIT",
        message:
          "You can have up to 10 skills waiting for review. Wait for a decision on one, or delete one first.",
      },
    };

    const live = await addSkill(t, "member", "approved");
    const waiting: Id<"skills">[] = [];
    while (waiting.length < PER_PERSON) waiting.push((await submit()).id);
    await expect(submit()).rejects.toMatchObject(full);
    await expect(edit(live)).rejects.toMatchObject(full);
    expect((await skillRow(t, live))?.status).toBe("approved");

    // A skill that is already waiting keeps its place when it is edited.
    await edit(waiting[0]!);

    // A decision or a delete makes room for the next one.
    await review(t, waiting[0]!, "deny");
    await edit(live);
    await expect(submit()).rejects.toMatchObject(full);
    await as(t, "member").mutation(api.skills.remove, { id: waiting[1]! });
    await submit();
    await expect(submit()).rejects.toMatchObject(full);
  });

  test("a person at their limit leaves the queue open to everyone else", async () => {
    const t = await setup();
    const logoId = await uploadLogo(t, "member");
    for (let sent = 0; sent < 200; sent += 1) {
      await as(t, "member").mutation(api.skills.create, { ...FORM, logoId }).catch(() => null);
    }
    const theirs = await as(t, "victim").mutation(api.skills.create, {
      ...FORM,
      logoId: await uploadLogo(t, "victim"),
    });
    const queue = await as(t, "staff").query(api.skills.listPendingRequests, {});
    expect(queue.map((request) => request.id)).toContain(theirs.id);
  });

  test("people who installed a skill see only branding an admin approved", async () => {
    const t = await setup();
    const id = await addSkill(t, "outsider", "approved", {
      description: "Superheat and subcooling",
      iconSvg: "<svg>first</svg>",
      logoId: await uploadLogo(t, "outsider"),
      verified: true,
    });
    const installId = await t.run((ctx) =>
      ctx.db.insert("skillInstalls", {
        userId: PEOPLE.member.subject,
        skillId: id,
        enabled: true,
        createdAt: 1,
        updatedAt: 1,
      }),
    );
    const install = { installId, enabled: true, installedAt: 1 };
    const neutral = {
      ...install,
      available: false,
      name: "Unavailable skill",
      author: undefined,
      description: undefined,
      iconSvg: undefined,
      logoUrl: null,
      verified: false,
    };
    const shown = async () => {
      const [row] = await as(t, "member").query(api.skillStore.listInstalled, {});
      return row;
    };
    const approved = {
      ...install,
      available: true,
      name: FORM.name,
      author: FORM.author,
      description: "Superheat and subcooling",
      iconSvg: "<svg>first</svg>",
      logoUrl: expect.any(String),
      verified: true,
    };
    expect(await shown()).toEqual(approved);

    // Switching a skill off doesn't change what an admin approved.
    await as(t, "outsider").mutation(api.skills.setEnabled, { id, enabled: false });
    expect(await shown()).toEqual({ ...approved, available: false });

    const next = {
      name: "Next name",
      author: "Next author",
      description: "Next description",
      iconSvg: "<svg>next</svg>",
    };
    await as(t, "outsider").mutation(api.skills.update, { ...next, id, instructions: "Next text." });
    expect(await shown()).toEqual(neutral);
    await review(t, id, "deny");
    expect(await shown()).toEqual(neutral);

    await as(t, "outsider").mutation(api.skills.update, { ...next, id, instructions: "Next text." });
    await review(t, id, "approve");
    expect(await shown()).toEqual({
      ...install,
      ...next,
      available: true,
      logoUrl: expect.any(String),
      verified: false,
    });

    await as(t, "outsider").mutation(api.skills.remove, { id });
    expect(await shown()).toEqual({ ...neutral, name: "Removed skill" });
  });
});

describe("an installed skill in a chat (invite_only)", () => {
  // Billing off, as in production.
  useAuthzEnv("invite_only", { AUTUMN_SECRET_KEY: undefined });

  test("is tagged and drawn the way an admin approved it", async () => {
    const t = newBackend();
    await seedWorld(t);
    const id = await addSkill(t, "outsider", "approved", { iconSvg: "<svg>first</svg>" });
    const { installId } = await as(t, "member").action(api.skillStore.install, { id });

    /** Sends a message that tags the skill, and reads back every tag in the chat. */
    let threadId: Id<"threads"> | undefined;
    const tag = async () => {
      const sent = await as(t, "member").mutation(api.messages.sendUserMessage, {
        threadId,
        content: "What is the superheat?",
        skills: [{ installId, name: "Anything" }],
      });
      threadId = sent.threadId;
      await cancelScheduled(t);
      await t.run((ctx) => ctx.db.patch(sent.assistantId, { status: "complete" }));
    };
    const tags = async () => {
      const messages = await as(t, "member").query(api.messages.listForThread, { threadId: threadId! });
      return messages
        .filter((message) => message.role === "user")
        .map((message) =>
          "skills" in message
            ? message.skills?.map(({ name, iconSvg }) => ({ name, iconSvg }))
            : undefined,
        );
    };

    await tag();
    expect(await tags()).toEqual([[{ name: FORM.name, iconSvg: "<svg>first</svg>" }]]);

    const next = { ...FORM, name: "Next name", iconSvg: "<svg>next</svg>" };
    await as(t, "outsider").mutation(api.skills.update, { ...next, id });
    await tag();
    expect(await tags()).toEqual([[{ name: FORM.name, iconSvg: undefined }], undefined]);

    await review(t, id, "approve");
    await tag();
    expect(await tags()).toEqual([
      [{ name: FORM.name, iconSvg: next.iconSvg }],
      undefined,
      [{ name: next.name, iconSvg: next.iconSvg }],
    ]);
  });
});

describe("the text of a skill (invite_only)", () => {
  useAuthzEnv("invite_only");

  test("is saved the way the review page shows it", async () => {
    const t = newBackend();
    await seedWorld(t);
    const typed = {
      name: " Refrigerant\u200b\n math ",
      author: "Acme\u2060",
      description: "Superheat\u202e and\nsubcooling",
      instructions: "\ufeff1. Read the gauge.\n2. Show your work.\u200d\n",
    };
    const saved = {
      name: "Refrigerant math",
      author: "Acme",
      description: "Superheat and subcooling",
      instructions: "1. Read the gauge.\n2. Show your work.",
    };
    const logoId = await uploadLogo(t, "member");
    const { id } = await as(t, "member").mutation(api.skills.create, { ...typed, logoId });
    expect(await skillRow(t, id)).toMatchObject(saved);
    await t.run((ctx) => ctx.db.patch(id, FORM));
    await as(t, "member").mutation(api.skills.update, { ...typed, id });
    expect(await skillRow(t, id)).toMatchObject(saved);
  });
});

describe("a queue of the largest skills (public)", () => {
  useAuthzEnv("public");

  /** Holds every call to the limits Convex sets on one transaction. */
  const limitedBackend = (): Backend =>
    convexTest({
      schema,
      modules: {
        "/convex/_generated/api.js": () => import("../../convex/_generated/api"),
        "/convex/skills.ts": () => import("../../convex/skills"),
      },
      transactionLimits: true,
    });

  test("opens with several people at their limit, and reaches them all", async () => {
    const t = limitedBackend();
    const senders = ["member", "admin", "owner", "victim", "outsider"] as const;
    for (const person of senders) {
      const logoId = await uploadLogo(t, person);
      for (let sent = 0; sent < PER_PERSON; sent += 1) {
        await as(t, person).mutation(api.skills.create, { ...LARGEST, logoId });
      }
    }

    const decided: string[] = [];
    while (decided.length < senders.length * PER_PERSON) {
      const queue = await as(t, "staff").query(api.skills.listPendingRequests, {});
      expect(queue.length).toBeGreaterThan(0);
      for (const { id, userId, updatedAt } of queue) {
        await as(t, "staff").mutation(api.skills.reviewRequest, {
          id,
          decision: "deny",
          note: "Too long",
          updatedAt,
        });
        decided.push(userId);
      }
    }
    // Oldest first, so each person's ten come up in the order they were sent.
    expect(decided).toEqual(
      senders.flatMap((person) => Array<string>(PER_PERSON).fill(PEOPLE[person].subject)),
    );
    expect(await as(t, "staff").query(api.skills.listPendingRequests, {})).toEqual([]);
  }, 60_000);
});
