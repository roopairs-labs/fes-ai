import { paginationOptsValidator } from "convex/server";
import { ConvexError, v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import {
  activeMembershipFor,
  appError,
  displayEmailFor,
  mutation,
  query,
  requireMember,
} from "./membership/guard";
import { PERMISSIONS, roleAtLeast } from "./membership/permissions";
import {
  cents,
  correctionOf,
  isOpen,
  MAX_CENTS,
  nextStatus,
  outcomeStatus,
  recorded,
  text,
} from "./procurement/policy";
import { parseProductItem } from "./procurement/productUrl";
import {
  askedFields,
  corrections,
  orderOutcome,
  orderStatus,
  receiptFields,
  requestFields,
  transitionEvent,
} from "./procurement/tables";
import { displayNameFromIdentity } from "./turns";
import { requireModule } from "./workspaceModules";

async function actorName(ctx: MutationCtx, userId: string) {
  const name = (await displayNameFromIdentity(ctx))?.trim();
  if (name) return name.slice(0, 100);
  // Native Clerk sessions often carry only a subject. The workspace roster
  // already exposes these same labels to the people who can see this order.
  const seat = await activeMembershipFor(ctx, userId);
  return seat?.name?.trim().slice(0, 100) || (await displayEmailFor(ctx, userId, seat?.email)) || "Team member";
}

/** Orders pages hold 1 to 100 rows, whatever a caller asks for. */
const MAX_ORDERS_PAGE = 100;
function pageSize(requested: number): number {
  return Number.isFinite(requested) ? Math.min(MAX_ORDERS_PAGE, Math.max(1, Math.floor(requested))) : MAX_ORDERS_PAGE;
}

export const overview = query({
  args: {},
  handler: async (ctx) => {
    const member = await requireMember(ctx, { minRole: PERMISSIONS.orders.view });
    await requireModule(ctx, member, "orders");
    const { workspaceId, userId, role } = member;
    return { workspaceId, userId, canApprove: roleAtLeast(role, PERMISSIONS.orders.approve) };
  },
});

// One status is its own index range, so an old request waiting behind any
// number of newer orders is still on the first page of what's waiting.
export const listOrders = query({
  args: {
    workspaceId: v.id("workspaces"),
    status: v.optional(orderStatus),
    paginationOpts: paginationOptsValidator,
  },
  handler: async (ctx, args) => {
    const member = await requireMember(ctx, { minRole: PERMISSIONS.orders.view });
    await requireModule(ctx, member, "orders");
    const { workspaceId, role } = member;
    if (workspaceId !== args.workspaceId)
      throw new ConvexError("Workspace changed. Reopen Orders.");
    const { status } = args;
    const orders = ctx.db.query("purchaseOrders");
    const result = await (status
      ? orders.withIndex("by_workspaceId_and_status", (q) =>
          q.eq("workspaceId", workspaceId).eq("status", status))
      : orders.withIndex("by_workspaceId", (q) => q.eq("workspaceId", workspaceId)))
      .order("desc")
      .paginate({ ...args.paginationOpts, numItems: pageSize(args.paginationOpts.numItems) });
    const abandoned = await abandonedOn(ctx, result.page);
    const canReconcile = roleAtLeast(role, PERMISSIONS.orders.reconcile);
    return {
      ...result,
      page: result.page.map((order) => {
        const buyerGone = abandoned.has(order._id);
        return { ...order, buyerGone, abandoned: buyerGone && canReconcile };
      }),
    };
  },
});

// A chat receipt can outlive the first page of results. The fragment is
// untrusted: a bad id and an inaccessible order look exactly the same.
export const orderById = query({
  args: { workspaceId: v.id("workspaces"), id: v.string() },
  handler: async (ctx, args) => {
    const member = await requireMember(ctx, { minRole: PERMISSIONS.orders.view });
    await requireModule(ctx, member, "orders");
    const { workspaceId, role } = member;
    if (workspaceId !== args.workspaceId || args.id.length > 128) return null;
    const id = ctx.db.normalizeId("purchaseOrders", args.id);
    if (!id) return null;
    const order = await ctx.db.get(id);
    if (!order || order.workspaceId !== workspaceId) return null;
    const recovery = await recoveryFor(ctx, order);
    return {
      ...order,
      buyerGone: recovery === "abandoned",
      recovery: roleAtLeast(role, PERMISSIONS.orders.reconcile) ? recovery : null,
    };
  },
});

function requestByKey(ctx: QueryCtx, workspaceId: Doc<"workspaces">["_id"], userId: string, key: string) {
  return ctx.db.query("purchaseOrders")
    .withIndex("by_workspaceId_and_requestedBy_and_requestKey", (q) =>
      q.eq("workspaceId", workspaceId).eq("requestedBy", userId).eq("requestKey", key),
    ).unique();
}

// A refresh can interrupt confirmation. The tab remembers only the opaque
// request key. Never look up a different person's receipt or guess by item.
export const manualReceipt = query({
  args: { workspaceId: v.id("workspaces"), expectedActorUserId: v.string(), requestKey: v.string() },
  handler: async (ctx, args) => {
    const member = await requireMember(ctx, { minRole: PERMISSIONS.orders.request });
    await requireModule(ctx, member, "orders", args.expectedActorUserId);
    if (args.workspaceId !== member.workspaceId) throw new ConvexError("Workspace changed. Reopen Orders.");
    if (!/^po_[a-zA-Z0-9_-]{5,69}$/.test(args.requestKey)) throw new ConvexError("Invalid request identifier.");
    const row = await requestByKey(ctx, member.workspaceId, member.userId, args.requestKey);
    return row?._id ?? null;
  },
});

// A chat message and a product share one request key, so opening that card again
// can't file the same purchase twice. Once every request it made is closed, asking
// again puts a number after the key, and the highest number is the latest request.
const ASK_AGAIN_KEY = /^(chat_[0-9a-f]{64})_\d\d$/;

/** Everything one chat card has asked for, latest first. */
function chatRequests(ctx: QueryCtx, workspaceId: Id<"workspaces">, userId: string, chatKey: string) {
  return ctx.db
    .query("purchaseOrders")
    .withIndex("by_workspaceId_and_requestedBy_and_requestKey", (q) =>
      q.eq("workspaceId", workspaceId).eq("requestedBy", userId)
        .gte("requestKey", chatKey).lte("requestKey", `${chatKey}_99`),
    )
    .order("desc")
    .take(99);
}

/** The request a chat card should show: the one that's still open, or the latest. */
export const chatReceipt = query({
  args: { workspaceId: v.id("workspaces"), expectedActorUserId: v.string(), requestKey: v.string() },
  returns: v.union(
    v.null(),
    v.object({
      id: v.id("purchaseOrders"),
      status: orderStatus,
      buyerGone: v.boolean(),
      askAgainKey: v.string(),
      ...askedFields,
    }),
  ),
  handler: async (ctx, { workspaceId, expectedActorUserId, requestKey }) => {
    const member = await requireMember(ctx, { minRole: PERMISSIONS.orders.request });
    await requireModule(ctx, member, "orders", expectedActorUserId);
    if (workspaceId !== member.workspaceId)
      throw appError("WORKSPACE_CHANGED", "Your workspace changed. Close this and start again.");
    if (!/^chat_[0-9a-f]{64}$/.test(requestKey))
      throw appError("INVALID_REQUEST_KEY", "Invalid request identifier.");
    const requests = await chatRequests(ctx, workspaceId, member.userId, requestKey);
    if (requests.length === 0) return null;
    const asked = Number(requests[0].requestKey.slice(requestKey.length + 1) || 1);
    const latest = requests.find(isOpen) ?? requests[0];
    const { _id: id, status, url, title, quantity, maxCents, shipTo, po } = latest;
    return {
      id, status, url, title, quantity, maxCents, shipTo, po,
      buyerGone: (await recoveryFor(ctx, latest)) === "abandoned",
      askAgainKey: `${requestKey}_${String(asked + 1).padStart(2, "0")}`,
    };
  },
});

export const request = mutation({
  args: { ...requestFields, expectedActorUserId: v.optional(v.string()) },
  handler: async (ctx, args) => {
    const member = await requireMember(ctx, { minRole: PERMISSIONS.orders.request });
    await requireModule(ctx, member, "orders", args.expectedActorUserId);
    const { workspaceId, userId } = member;
    if (workspaceId !== args.workspaceId)
      throw new ConvexError("Workspace changed. Reopen Orders.");
    if (!/^[a-zA-Z0-9_-]{8,72}$/.test(args.requestKey))
      throw new ConvexError("Invalid request identifier.");
    const product = parseProductItem(text(args.url, "product link", 2048));
    if (!product)
      throw new ConvexError(
        "Use a US product link from Home Depot, Lowe's, Amazon or Grainger.",
      );
    if (
      !Number.isInteger(args.quantity) ||
      args.quantity < 1 ||
      args.quantity > 999
    )
      throw new ConvexError("Enter a quantity from 1 to 999.");
    const fields = {
      title: text(args.title, "product name", 160),
      url: product.url,
      quantity: args.quantity,
      maxCents: cents(args.maxCents, MAX_CENTS),
      shipTo: text(args.shipTo.replace(/[\r\n]+/g, " "), "destination", 240),
      po: args.po?.trim() ? text(args.po, "PO number", 80) : undefined,
    };
    const previous = await requestByKey(ctx, workspaceId, userId, args.requestKey);
    if (previous) {
      const fieldsMatch = (["title", "quantity", "maxCents", "shipTo", "po"] as const)
        .every((key) => previous[key] === fields[key]);
      if (!fieldsMatch || parseProductItem(previous.url)?.itemKey !== product.itemKey) {
        throw new ConvexError(
          "This request already exists with different details. Check Orders before starting a new request.",
        );
      }
      return previous._id;
    }
    const chatKey = ASK_AGAIN_KEY.exec(args.requestKey)?.[1];
    if (chatKey && (await chatRequests(ctx, workspaceId, userId, chatKey)).some(isOpen))
      throw appError(
        "STILL_OPEN",
        "You already asked for this, and that request is still open. Check Orders before asking again.",
      );
    const requesterName = await actorName(ctx, userId);
    return await ctx.db.insert("purchaseOrders", {
      ...fields,
      workspaceId,
      requestKey: args.requestKey,
      requestedBy: userId,
      requesterName,
      status: "requested",
      history: [{ at: Date.now(), by: requesterName, byUserId: userId, status: "requested" }],
    });
  },
});

export const transition = mutation({
  args: {
    workspaceId: v.id("workspaces"),
    id: v.id("purchaseOrders"),
    expectedActorUserId: v.optional(v.string()),
    event: transitionEvent,
    expectedStatus: v.optional(orderStatus),
    confirmedNotPlaced: v.optional(v.boolean()),
    ...receiptFields,
  },
  handler: async (ctx, args) => {
    const member = await requireMember(ctx);
    await requireModule(ctx, member, "orders", args.expectedActorUserId);
    const { workspaceId, userId, role } = member;
    const order = await ctx.db.get(args.id);
    if (
      !order ||
      workspaceId !== args.workspaceId ||
      order.workspaceId !== workspaceId
    )
      throw new ConvexError("Order not found in this workspace.");
    const status = nextStatus(order, args.event, { userId, role });
    if (args.expectedStatus !== undefined && order.status !== args.expectedStatus)
      throw new ConvexError("Order status changed. Check its history before continuing.");
    // Old tabs send the same cancellation for pending requests and active checkouts.
    if (args.event === "cancel" && order.status === "approved") {
      if (args.expectedStatus === undefined)
        throw new ConvexError("Reload Orders and check with the store before cancelling this checkout.");
      if (!args.confirmedNotPlaced)
        throw new ConvexError("Confirm that nothing was placed with the store before cancelling.");
    }
    const receipt =
      args.event === "record"
        ? {
            orderNumber: recorded.orderNumber(args.orderNumber),
            totalCents: cents(args.totalCents, order.maxCents, 0),
          }
        : {};
    const shipment =
      args.event === "ship"
        ? {
            carrier: recorded.carrier(args.carrier),
            trackingNumber: recorded.trackingNumber(args.trackingNumber),
          }
        : {};
    await ctx.db.patch(args.id, {
      ...receipt,
      ...shipment,
      ...(args.event === "approve" ? { buyerId: userId } : {}),
      status,
      history: [
        ...order.history,
        { at: Date.now(), by: await actorName(ctx, userId), byUserId: userId, status },
      ],
    });
  },
});

// An approved checkout whose buyer no longer holds an approver seat here is
// abandoned. While the buyer still can, the owner only ever gets the
// over-limit receipt exception; nothing says it was actually overpaid.
function recoveryOf(order: Doc<"purchaseOrders">, buyer: Doc<"memberships"> | null) {
  if (order.status !== "approved") return null;
  return buyer?.workspaceId === order.workspaceId && roleAtLeast(buyer.role, PERMISSIONS.orders.record)
    ? "over_limit" as const
    : "abandoned" as const;
}

async function recoveryFor(ctx: QueryCtx, order: Doc<"purchaseOrders">) {
  const buyer = order.buyerId ? await activeMembershipFor(ctx, order.buyerId) : null;
  return recoveryOf(order, buyer);
}

// The list flags the same abandoned checkouts orderById reports. Everyone
// is told the buyer is gone, and only an owner is offered the way to settle it.
// One seat lookup per distinct buyer on the page, never per row, and never
// a roster scan, so a large workspace reads the same few seats.
async function abandonedOn(ctx: QueryCtx, page: Doc<"purchaseOrders">[]) {
  const approved = page.filter((order) => order.status === "approved");
  const buyerIds = [...new Set(approved.flatMap((order) => order.buyerId ?? []))];
  const seats = new Map(
    await Promise.all(
      buyerIds.map(async (id) => [id, await activeMembershipFor(ctx, id)] as const),
    ),
  );
  const ids = approved
    .filter((order) => recoveryOf(order, seats.get(order.buyerId ?? "") ?? null) === "abandoned")
    .map((order) => order._id as string);
  return new Set(ids);
}

// Reconcile facts already confirmed with the store. Never authorize another
// checkout, transfer the buyer claim or retroactively raise the approved cap.
export const reconcile = mutation({
  args: {
    workspaceId: v.id("workspaces"),
    id: v.id("purchaseOrders"),
    expectedActorUserId: v.optional(v.string()),
    resolution: v.union(
      v.object({ kind: v.literal("not_placed"), confirmed: v.literal(true) }),
      v.object({
        kind: v.literal("paid"), confirmed: v.literal(true),
        orderNumber: v.string(), totalCents: v.number(),
      }),
    ),
  },
  handler: async (ctx, { workspaceId, id, resolution, expectedActorUserId }) => {
    const actor = await requireMember(ctx, { minRole: PERMISSIONS.orders.reconcile });
    await requireModule(ctx, actor, "orders", expectedActorUserId);
    const order = await ctx.db.get(id);
    if (!order || actor.workspaceId !== workspaceId || order.workspaceId !== workspaceId)
      throw new ConvexError("Order not found in this workspace.");
    const recovery = await recoveryFor(ctx, order);
    if (!recovery) throw new ConvexError("Checkout has changed. Check the order history.");
    if (recovery === "over_limit" && (resolution.kind !== "paid" || resolution.totalCents <= order.maxCents))
      throw new ConvexError("The assigned buyer still handles this checkout.");
    const status = resolution.kind === "paid" ? "ordered" as const : "cancelled" as const;
    const receipt = resolution.kind === "paid" ? {
      orderNumber: recorded.orderNumber(resolution.orderNumber),
      totalCents: cents(resolution.totalCents, MAX_CENTS, 0),
    } : {};
    await ctx.db.patch(id, {
      ...receipt,
      status,
      history: [...order.history, {
        at: Date.now(), by: await actorName(ctx, actor.userId), byUserId: actor.userId, status,
        reconciled: true, reconciledBy: actor.userId,
      }],
    });
  },
});

/** Steps an order's history can reach by going back over it. A full page of
 *  orders this long still fits in one read. */
const MAX_HISTORY = 50;
function requireRoom(order: Doc<"purchaseOrders">) {
  if (order.history.length >= MAX_HISTORY)
    throw appError("HISTORY_FULL", "This order has been changed too many times to change it again.");
}

// A typo in the receipt or the tracking is fixed in place, whatever the order's
// status. The history keeps the old value and who changed it. Past the approved
// limit stays the owner's call, as it is in reconcile.
export const correct = mutation({
  args: {
    workspaceId: v.id("workspaces"),
    id: v.id("purchaseOrders"),
    expectedActorUserId: v.string(),
    changes: corrections,
  },
  returns: v.null(),
  handler: async (ctx, { workspaceId, id, expectedActorUserId, changes }) => {
    const actor = await requireMember(ctx, { minRole: PERMISSIONS.orders.correct });
    await requireModule(ctx, actor, "orders", expectedActorUserId);
    const order = await ctx.db.get(id);
    if (!order || actor.workspaceId !== workspaceId || order.workspaceId !== workspaceId)
      throw appError("ORDER_NOT_FOUND", "Order not found in this workspace.");
    const corrected = correctionOf(order, changes);
    if (!corrected) return null;
    if (
      corrected.totalCents && corrected.totalCents.to > order.maxCents &&
      !roleAtLeast(actor.role, PERMISSIONS.orders.reconcile)
    )
      throw appError(
        "OVER_LIMIT",
        `That's over the $${(order.maxCents / 100).toFixed(2)} limit, so only an owner can save it.`,
      );
    requireRoom(order);
    await ctx.db.patch(id, {
      orderNumber: corrected.orderNumber?.to ?? order.orderNumber,
      totalCents: corrected.totalCents?.to ?? order.totalCents,
      carrier: corrected.carrier?.to ?? order.carrier,
      trackingNumber: corrected.trackingNumber?.to ?? order.trackingNumber,
      history: [...order.history, {
        at: Date.now(), by: await actorName(ctx, actor.userId), byUserId: actor.userId,
        status: order.status, corrected,
      }],
    });
    return null;
  },
});

// Not every order arrives: the store cancels it, it gets lost, or the money
// comes back. The people who mark deliveries record that here, and can change
// it later, because lost packages turn up and orders get closed by mistake.
// Nothing here contacts the store. The steps someone saw say more than the
// status: an order can be closed and reopened while they decide.
export const setOutcome = mutation({
  args: {
    workspaceId: v.id("workspaces"),
    id: v.id("purchaseOrders"),
    expectedActorUserId: v.string(),
    expectedSteps: v.number(),
    outcome: orderOutcome,
  },
  returns: v.null(),
  handler: async (ctx, { workspaceId, id, expectedActorUserId, expectedSteps, outcome }) => {
    const actor = await requireMember(ctx, { minRole: PERMISSIONS.orders.setOutcome });
    await requireModule(ctx, actor, "orders", expectedActorUserId);
    const order = await ctx.db.get(id);
    if (!order || actor.workspaceId !== workspaceId || order.workspaceId !== workspaceId)
      throw appError("ORDER_NOT_FOUND", "Order not found in this workspace.");
    const status = outcomeStatus(order, outcome);
    if (status === order.status) return null;
    if (order.history.filter((step) => !step.corrected).length !== expectedSteps)
      throw appError(
        "ORDER_CHANGED",
        `Someone changed this order while you had it open, and it's now ${order.status}. If you still need to change it, pick what happened and save again.`,
      );
    if (order.status !== "ordered" && order.status !== "shipped") requireRoom(order);
    await ctx.db.patch(id, {
      status,
      history: [...order.history, {
        at: Date.now(), by: await actorName(ctx, actor.userId), byUserId: actor.userId, status,
      }],
    });
    return null;
  },
});
