import { describe, expect, test } from "bun:test";
import { makeFunctionReference, paginationOptsValidator } from "convex/server";
import { ConvexError, v } from "convex/values";

import { components } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import { mutation, query, type MutationCtx, type QueryCtx } from "../../convex/_generated/server";
import { isPlatformAdminUserId, requireMember } from "../../convex/membership/guard";
import { controlProblem, intrusions, type Case } from "./lib/cases";
import { applySettings } from "./lib/world";
import { chats } from "./areas/chats";
import { orders } from "./areas/orders";

/* The suite is worth trusting only if it finds a hole that is there. These
   functions exist only in this file. Two are right, two never work, and each
   of the others lacks one check. */

const args = { id: v.id("purchaseOrders") };
const file = { storageId: v.id("_storage") };
const refused = (message = "Order not found.") => new ConvexError(message);

async function ownOrder(ctx: QueryCtx | MutationCtx, id: Id<"purchaseOrders">) {
  const { workspaceId } = await requireMember(ctx);
  const order = await ctx.db.get(id);
  if (order?.workspaceId !== workspaceId) throw refused();
  return order;
}

const functions = {
  read: query({ args, handler: (ctx, { id }) => ownOrder(ctx, id) }),
  edit: mutation({
    args,
    handler: async (ctx, { id }) => ctx.db.patch((await ownOrder(ctx, id))._id, { shipTo: "Roof" }),
  }),

  refusesEveryone: query({
    args,
    handler: () => {
      throw refused();
    },
  }),
  findsNothing: query({ args, handler: () => null }),

  readsAny: query({ args, handler: (ctx, { id }) => ctx.db.get(id) }),
  countsAll: query({ args, handler: async (ctx) => (await ctx.db.query("purchaseOrders").collect()).length }),
  saysWhy: query({
    args,
    handler: async (ctx, { id }) => {
      if (!(await ctx.db.get(id))) throw refused();
      return await ownOrder(ctx, id).catch(() => {
        throw refused("That order belongs to another company.");
      });
    },
  }),
  trustsPlatformAdmins: query({
    args,
    handler: async (ctx, { id }) => {
      const { userId } = await requireMember(ctx);
      return isPlatformAdminUserId(userId) ? await ctx.db.get(id) : await ownOrder(ctx, id);
    },
  }),
  trustsWhoeverAsked: query({
    args,
    handler: async (ctx, { id }) => {
      const { userId } = await requireMember(ctx);
      const order = await ctx.db.get(id);
      return order?.requestedBy === userId ? order : await ownOrder(ctx, id);
    },
  }),
  editsAny: mutation({
    args,
    handler: async (ctx, { id }) => {
      if (await ctx.db.get(id)) await ctx.db.patch(id, { shipTo: "Roof" });
    },
  }),
  linksAny: mutation({
    args,
    handler: async (ctx, { id }) => {
      const { workspaceId } = await requireMember(ctx);
      const own = await ctx.db
        .query("purchaseOrders")
        .withIndex("by_workspaceId", (q) => q.eq("workspaceId", workspaceId))
        .first();
      if (own) await ctx.db.patch(own._id, { po: id });
    },
  }),
  schedulesAny: mutation({
    args,
    handler: async (ctx, { id }) => {
      await ctx.scheduler.runAfter(60_000, makeFunctionReference<"mutation">("planted:edit"), { id });
    },
  }),
  editsAnySoon: mutation({
    args,
    handler: async (ctx, { id }) => {
      await ctx.scheduler.runAfter(0, makeFunctionReference<"mutation">("planted:editsAny"), { id });
    },
  }),
  seatsFormerColleagues: mutation({
    args,
    handler: async (ctx) => {
      const { workspaceId } = await requireMember(ctx);
      const former = await ctx.db
        .query("memberships")
        .withIndex("by_workspace_status_role", (q) => q.eq("workspaceId", workspaceId).eq("status", "removed"))
        .first();
      if (former) await ctx.db.patch(former._id, { status: "active" });
    },
  }),
  trustsLaterPages: query({
    args: { workspaceId: v.id("workspaces"), paginationOpts: paginationOptsValidator },
    handler: async (ctx, { workspaceId, paginationOpts }) => {
      const seat = await requireMember(ctx);
      if (!paginationOpts.cursor && workspaceId !== seat.workspaceId) throw refused();
      return await ctx.db
        .query("purchaseOrders")
        .withIndex("by_workspaceId", (q) => q.eq("workspaceId", workspaceId))
        .paginate(paginationOpts);
    },
  }),

  opensAnyFile: query({ args: file, handler: (ctx, { storageId }) => ctx.storage.getUrl(storageId) }),
  deletesAnyFile: mutation({
    args: file,
    handler: async (ctx, { storageId }) => {
      if (await ctx.storage.getUrl(storageId)) await ctx.storage.delete(storageId);
    },
  }),
  readsAnyReply: query({
    args: { streamId: v.string() },
    handler: (ctx, { streamId }) => ctx.runQuery(components.persistentTextStreaming.lib.getStreamText, { streamId }),
  }),
};

const planted = { "/convex/planted.ts": async () => functions };
const setup = { areas: [orders], planted };
const chatSetup = { areas: [chats], planted };

/** What a planted function is sent, when it is not an order's id. */
const sent: Partial<Record<keyof typeof functions, Case["args"]>> = {
  trustsLaterPages: ({ workspaceId }) => ({ workspaceId, paginationOpts: { numItems: 10, cursor: null } }),
  opensAnyFile: ({ picture }) => ({ storageId: picture }),
  deletesAnyFile: ({ picture }) => ({ storageId: picture }),
  readsAnyReply: ({ streamId }) => ({ streamId }),
};

const calling = (name: keyof typeof functions): Case => ({
  name,
  kind: "isMutation" in functions[name] ? "mutation" : "query",
  fn: makeFunctionReference(`planted:${name}`),
  args: sent[name] ?? (({ requested }) => ({ id: requested })),
});

describe("the isolation suite", () => {
  applySettings("invite_only");

  test.each([
    ["readsAny", "Beta's owner, with Acme's id: can tell Acme exists"],
    ["countsAll", "Beta's owner: can tell Acme exists"],
    ["saysWhy", "Beta's owner, with Acme's id: can tell Acme exists"],
    ["trustsPlatformAdmins", "a platform admin, with Acme's id: can tell Acme exists"],
    ["trustsWhoeverAsked", "someone who left Acme and now owns Beta, with Acme's id: can tell Acme exists"],
    ["editsAny", "Beta's owner, with Acme's id: changed Acme's rows"],
    ["linksAny", "Beta's owner, with Acme's id: saved a row that points at Acme"],
    ["schedulesAny", "Beta's owner, with Acme's id: saved a row that points at Acme"],
    ["editsAnySoon", "Beta's owner, with Acme's id: changed Acme's rows"],
    ["seatsFormerColleagues", "Beta's owner: gave someone a second seat"],
    ["trustsLaterPages", "Beta's owner, with Acme's workspaceId and paginationOpts: can tell Acme exists"],
  ] as const)("finds the hole in %s", async (name, problem) => {
    const [first] = await intrusions(setup, orders, calling(name));
    expect(first).toStartWith(problem);
  });

  // Kept outside the app's own tables.
  test.each([
    ["opensAnyFile", "Beta's owner, with Acme's storageId: can tell Acme exists"],
    ["deletesAnyFile", "Beta's owner, with Acme's storageId: changed Acme's rows"],
    ["readsAnyReply", "Beta's owner, with Acme's streamId: can tell Acme exists"],
  ] as const)("finds the hole in %s", async (name, problem) => {
    const [first] = await intrusions(chatSetup, chats, calling(name));
    expect(first).toStartWith(problem);
  });

  test.each(["read", "edit"] as const)("passes %s, which checks the workspace", async (name) => {
    expect(await intrusions(setup, orders, calling(name))).toEqual([]);
    expect(await controlProblem(setup, orders, calling(name))).toBeNull();
  });

  test.each([
    ["refusesEveryone", 'refused at Acme: "Order not found."'],
    ["findsNothing", "did not reach Acme's data: null"],
  ] as const)("does not count %s as closed", async (name, problem) => {
    expect(await intrusions(setup, orders, calling(name))).toEqual([]);
    expect(await controlProblem(setup, orders, calling(name))).toBe(problem);
  });
});
