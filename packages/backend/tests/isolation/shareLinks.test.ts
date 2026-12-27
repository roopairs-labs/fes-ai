import { describe, expect, test } from "bun:test";

import { api } from "../../convex/_generated/api";
import type { Doc, Id } from "../../convex/_generated/dataModel";
import type { MutationCtx } from "../../convex/_generated/server";
import { chats } from "./areas/chats";
import { documents } from "./areas/documents";
import { runDueJobs, type Backend } from "./lib/backend";
import { allRows, applySettings, identityOf, namedAtAcme, openWorld } from "./lib/world";

/* A share link is meant to let someone outside Acme read a chat, a document or
   a visual, so it has no ordinary case. What must hold: the link shows them the
   page and no more, a link that is off shows them nothing, and what they do
   with a copy of the chat never touches Acme's. */

const setup = { areas: [chats, documents] };
const LINK = { shareId: "acme-link" };

type Files = Awaited<ReturnType<typeof documents.seed>>;
type Client = Pick<Backend, "query">;

/** Everyone outside Acme, each with a world to themselves. */
async function* outsiders() {
  const { intruders } = await openWorld(setup);
  for (const caller of new Set(intruders.map((intruder) => intruder.caller))) {
    const world = await openWorld(setup, caller);
    const [seededChat, files] = world.acme.seeded as [Awaited<ReturnType<typeof chats.seed>>, Files];
    const chat = { threadId: world.acme.side.thread, ...seededChat };
    yield { who: caller.name, caller, world, chat, files, client: world.t.withIdentity(identityOf(caller)) };
  }
}

describe.each(["invite_only", "public"] as const)("Acme's share links (%s)", (accessMode) => {
  applySettings(accessMode);

  test("show what is on the page, and nothing else of Acme's", async () => {
    for await (const { who, world, chat, client } of outsiders()) {
      const onPage = [chat.question, chat.reply, chat.followUp, chat.document];
      const page = await client.query(api.threads.getSharedThread, { ...LINK, sandboxedPreview: true });
      expect(namedAtAcme(world, page).sort(), who).toEqual([...onPage, chat.page].sort());
      const fromAnOldTab = await client.query(api.threads.getSharedThread, LINK);
      expect(namedAtAcme(world, fromAnOldTab).sort(), who).toEqual(onPage.sort());

      const picture = await world.t.run((ctx) => ctx.storage.getUrl(chat.picture));
      expect(JSON.stringify(page).match(/https?:[^"]+/g), who).toEqual([picture!]);
    }
  });

  const off: Record<string, Partial<Doc<"threads">> | "deleted"> = {
    "once sharing is turned off": { shareId: undefined },
    "to an incognito chat": { incognito: true },
    "once the chat is deleted": "deleted",
  };
  test.each(Object.entries(off))("open nothing %s", async (_when, change) => {
    for await (const { who, world, chat, client } of outsiders()) {
      await world.t.run((ctx) => (change === "deleted" ? ctx.db.delete(chat.threadId) : ctx.db.patch(chat.threadId, change)));
      const before = await allRows(world.t);
      expect(await client.query(api.threads.getSharedThread, LINK), who).toBeNull();
      await expect(client.mutation(api.threads.forkSharedThread, LINK), who).rejects.toThrow("isn't available");
      expect(await allRows(world.t), who).toEqual(before);
    }
  });

  test("give them a copy with nothing of Acme's in it", async () => {
    for await (const { who, caller, world, client } of outsiders()) {
      await client.mutation(api.threads.forkSharedThread, LINK);
      const after = await allRows(world.t);
      const copied = [...after.values()].filter(({ _id }) => !world.baseline.has(_id));
      expect(namedAtAcme(world, copied), who).toEqual([]);
      expect(new Set(copied.flatMap(({ userId }) => userId ?? [])), who).toEqual(new Set([caller.userId]));
      for (const { _id } of copied) after.delete(_id);
      expect(after, who).toEqual(world.baseline);
    }
  });

  test("leave Acme's chat alone whatever happens to the copy", async () => {
    for await (const { who, world, client } of outsiders()) {
      const { threadId } = await client.mutation(api.threads.forkSharedThread, LINK);
      const [first, reply] = (await client.query(api.messages.listForThread, { threadId })) as { id: Id<"messages"> }[];
      const steps = {
        edited: () => client.mutation(api.messages.updateUserMessage, { threadId, messageId: first!.id, content: "Mine now" }),
        branched: () => client.mutation(api.threads.branchThread, { threadId, messageId: reply!.id }),
        shared: () => client.mutation(api.threads.shareThread, { threadId }),
        "rolled back": () => client.mutation(api.threads.rollbackToMessage, { threadId, messageId: first!.id }),
        deleted: () => client.mutation(api.threads.deleteThread, { threadId }),
      };
      for (const [step, run] of Object.entries(steps)) {
        await run();
        await runDueJobs(world.t);
        const rows = await allRows(world.t);
        const changed = [...world.acmeIds].filter((id) => !Bun.deepEquals(rows.get(id), world.baseline.get(id)));
        expect(changed, `${who}, copy ${step}`).toEqual([]);
      }
    }
  });

  const pages = {
    document: {
      open: (client: Client) => client.query(api.documents.getSharedDocument, { shortId: "acme-document" }),
      shows: { title: "Checklist for acme", content: "Check the fan at acme.", format: "markdown" },
    },
    visual: {
      open: (client: Client) => client.query(api.html.getSharedArtifact, { shortId: "acme-visual" }),
      shows: { title: "Chart for acme", content: "<p>Fan at acme</p>", kind: "full", runtime: "html" },
    },
  } as const;
  const closed: Record<string, (ctx: MutationCtx, files: Files) => Promise<unknown>> = {
    "once its chat is deleted": (ctx, { chat }) => ctx.db.delete(chat),
    "in an incognito chat": (ctx, { chat }) => ctx.db.patch(chat, { incognito: true }),
    "while it is being written": async (ctx, { linkedDocument, linkedPage }) => {
      await ctx.db.patch(linkedDocument, { status: "streaming" });
      await ctx.db.patch(linkedPage, { status: "streaming" });
    },
  };

  describe.each(Object.entries(pages))("to a %s", (_what, { open, shows }) => {
    test("show it, and nothing else of Acme's", async () => {
      for await (const { who, client } of outsiders()) expect(await open(client), who).toEqual(shows);
    });

    test.each(Object.entries(closed))("open nothing %s", async (_when, change) => {
      for await (const { who, world, files, client } of outsiders()) {
        await world.t.run((ctx) => change(ctx, files));
        expect(await open(client), who).toBeNull();
      }
    });
  });

  test("to a visual that reads live data show none of it", async () => {
    for await (const { who, world, files, client } of outsiders()) {
      const bindings = [{ id: "open-orders", integration: "Books", tool: "list_orders" }];
      await world.t.run((ctx) => ctx.db.patch(files.linkedPage, { bindings }));
      expect(await pages.visual.open(client), who).toEqual({ dataLocked: true });
    }
  });
});
