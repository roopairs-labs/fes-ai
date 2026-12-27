import { api } from "../../../convex/_generated/api";
import type { Doc } from "../../../convex/_generated/dataModel";
import { defineArea } from "../lib/cases";
import { NOW } from "../lib/world";

const DETAILS = {
  title: "Evaporator fan motor",
  url: "https://www.homedepot.com/p/fan-motor/123456789",
  quantity: 2,
  maxCents: 30_000,
  shipTo: "Loading dock",
  po: "PO-77",
};

export const orders = defineArea({
  files: ["procurement"],

  async seed(ctx, { tag, workspaceId, me }) {
    const add = (
      status: Doc<"purchaseOrders">["status"], orderNumber?: string, requestKey = `po_${status}_${tag}`,
    ) =>
      ctx.db.insert("purchaseOrders", {
        ...DETAILS, workspaceId, requestKey, requestedBy: me.userId, requesterName: me.name,
        buyerId: me.userId, status, orderNumber, history: [{ at: NOW, by: me.name, status }],
      });
    const chatKey = `chat_${Buffer.from(tag).toString("hex").padEnd(64, "0")}`;
    await add("declined", undefined, chatKey);
    return {
      chatKey,
      orderKey: `po_requested_${tag}`,
      requested: await add("requested"),
      approved: await add("approved"),
      ordered: await add("ordered", "HD-1001"),
      shipped: await add("shipped"),
    };
  },

  cases: (on) => [
    on.query(api.procurement.overview, () => ({})),
    on.query(api.procurement.listOrders, (side) => ({
      workspaceId: side.workspaceId, paginationOpts: { numItems: 10, cursor: null },
    })),
    on.query(
      api.procurement.listOrders,
      (side) => ({
        workspaceId: side.workspaceId, status: "requested", paginationOpts: { numItems: 10, cursor: null },
      }),
      { when: "by status" },
    ),
    on.query(api.procurement.orderById, (side) => ({ workspaceId: side.workspaceId, id: side.approved })),
    on.query(api.procurement.manualReceipt, (side) => ({
      workspaceId: side.workspaceId, expectedActorUserId: side.me.userId, requestKey: side.orderKey,
    })),
    on.query(api.procurement.chatReceipt, (side) => ({
      workspaceId: side.workspaceId, expectedActorUserId: side.me.userId, requestKey: side.chatKey,
    })),
    on.mutation(
      api.procurement.request,
      (side) => ({
        ...DETAILS, workspaceId: side.workspaceId, expectedActorUserId: side.me.userId, requestKey: "po_brand_new_key",
      }),
      { when: "new" },
    ),
    on.mutation(
      api.procurement.request,
      (side) => ({
        ...DETAILS, workspaceId: side.workspaceId, expectedActorUserId: side.me.userId, requestKey: side.orderKey,
      }),
      { when: "repeating a key" },
    ),
    on.mutation(
      api.procurement.request,
      (side) => ({ ...DETAILS, po: undefined, workspaceId: side.workspaceId, requestKey: "po_brand_new_key" }),
      { when: "from an old tab" },
    ),
    ...(["approve", "decline", "cancel"] as const).map((event) =>
      on.mutation(
        api.procurement.transition,
        (side) => ({
          workspaceId: side.workspaceId, id: side.requested, expectedActorUserId: side.me.userId, event,
        }),
        { when: event },
      ),
    ),
    on.mutation(
      api.procurement.transition,
      (side) => ({
        workspaceId: side.workspaceId, id: side.approved, expectedActorUserId: side.me.userId,
        event: "cancel", expectedStatus: "approved", confirmedNotPlaced: true,
      }),
      { when: "cancel a checkout" },
    ),
    on.mutation(
      api.procurement.transition,
      (side) => ({
        workspaceId: side.workspaceId, id: side.approved, expectedActorUserId: side.me.userId,
        event: "record", orderNumber: "HD-1001", totalCents: 25_000,
      }),
      { when: "record" },
    ),
    on.mutation(
      api.procurement.transition,
      (side) => ({
        workspaceId: side.workspaceId, id: side.ordered, expectedActorUserId: side.me.userId,
        event: "ship", carrier: "UPS", trackingNumber: "1Z999",
      }),
      { when: "ship" },
    ),
    on.mutation(
      api.procurement.transition,
      (side) => ({
        workspaceId: side.workspaceId, id: side.shipped, expectedActorUserId: side.me.userId, event: "deliver",
      }),
      { when: "deliver" },
    ),
    on.mutation(
      api.procurement.transition,
      (side) => ({ workspaceId: side.workspaceId, id: side.requested, event: "approve" }),
      { when: "from an old tab" },
    ),
    on.mutation(
      api.procurement.transition,
      (side) => ({
        workspaceId: side.workspaceId, id: side.ordered, expectedActorUserId: side.me.userId,
        event: "ship", expectedStatus: "requested", carrier: "UPS", trackingNumber: "1Z999",
      }),
      { when: "on a status that has moved on", acmeIsRefused: "Order status changed" },
    ),
    on.mutation(api.procurement.correct, (side) => ({
      workspaceId: side.workspaceId, id: side.ordered, expectedActorUserId: side.me.userId,
      changes: { orderNumber: { from: "HD-1001", to: "HD-1010" } },
    })),
    on.mutation(api.procurement.setOutcome, (side) => ({
      workspaceId: side.workspaceId, id: side.ordered, expectedActorUserId: side.me.userId,
      expectedSteps: 1, outcome: "cancelled",
    })),
    on.mutation(api.procurement.reconcile, (side) => ({
      workspaceId: side.workspaceId,
      id: side.approved,
      expectedActorUserId: side.me.userId,
      resolution: { kind: "paid", confirmed: true, orderNumber: "HD-1002", totalCents: 30_001 },
    })),
    on.mutation(
      api.procurement.reconcile,
      (side) => ({
        workspaceId: side.workspaceId, id: side.approved,
        resolution: { kind: "paid", confirmed: true, orderNumber: "HD-1002", totalCents: 30_001 },
      }),
      { when: "from an old tab" },
    ),
  ],
});
