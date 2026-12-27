import { createHash } from "node:crypto";

import { api } from "../../../convex/_generated/api";
import { defineArea } from "../lib/cases";
import { NOW } from "../lib/world";

const DETAILS = {
  company: { slug: "bay-area-refrigeration", name: "Bay Area Refrigeration", source: "fes" as const },
  equipment: "Walk-in cooler",
  brand: "Heatcraft",
  model: "LSF120",
  problem: "Holding at 48F since this morning",
  urgency: "today" as const,
  siteName: "Fremont kitchen",
  zip: "94538",
  contactName: "Kitchen manager",
  contactPhone: "510-555-0100",
};

/** What the form insists on. */
const REQUIRED = { ...DETAILS, brand: undefined, model: undefined, siteName: undefined };

const CARD = { savedPhase: "message-1:0", source: "fes", companyId: DETAILS.company.slug } as const;

export const serviceRequests = defineArea({
  files: ["serviceRequests/requests"],

  async seed(ctx, { workspaceId, me, thread }) {
    // The key cardAttempt looks for when a saved card is opened again.
    const scope = JSON.stringify([workspaceId, me.userId, thread, CARD.savedPhase, CARD.source, CARD.companyId]);
    const requestKey = `svc_${createHash("sha256").update(scope).digest("hex").slice(0, 48)}_00000001`;
    const request = await ctx.db.insert("serviceRequests", {
      ...DETAILS, workspaceId, createdBy: me.userId, threadId: thread, requestKey, status: "submitted",
      statusHistory: [{ status: "submitted", at: NOW, by: me.userId }], createdAt: NOW, updatedAt: NOW,
    });
    return { request, requestKey };
  },

  cases: (on) => [
    on.query(api.serviceRequests.requests.list, () => ({})),
    on.query(api.serviceRequests.requests.list, () => ({ status: "submitted" }), { when: "by status" }),
    on.query(api.serviceRequests.requests.listPage, (side) => ({
      workspaceId: side.workspaceId, expectedActorUserId: side.me.userId, paginationOpts: { numItems: 10, cursor: null },
    })),
    on.query(
      api.serviceRequests.requests.listPage,
      (side) => ({
        workspaceId: side.workspaceId, expectedActorUserId: side.me.userId, status: "submitted",
        paginationOpts: { numItems: 10, cursor: null },
      }),
      { when: "by status" },
    ),
    on.query(api.serviceRequests.requests.get, (side) => ({
      id: side.request, workspaceId: side.workspaceId, expectedActorUserId: side.me.userId,
    })),
    on.query(api.serviceRequests.requests.get, (side) => ({ id: side.request }), { when: "from an old tab" }),
    on.query(
      api.serviceRequests.requests.cardAttempt,
      (side) => ({ ...CARD, workspaceId: side.workspaceId, expectedCreator: side.me.userId, threadId: side.thread }),
      { acmeGets: (answer) => (answer as { receipt: boolean }).receipt },
    ),
    on.mutation(
      api.serviceRequests.requests.create,
      (side) => ({ ...DETAILS, workspaceId: side.workspaceId, threadId: side.thread, requestKey: "svc_brand_new_key" }),
      { when: "new" },
    ),
    on.mutation(
      api.serviceRequests.requests.create,
      (side) => ({ ...DETAILS, workspaceId: side.workspaceId, threadId: side.thread, requestKey: side.requestKey }),
      { when: "repeating a key" },
    ),
    on.mutation(
      api.serviceRequests.requests.create,
      (side) => ({ ...REQUIRED, workspaceId: side.workspaceId, requestKey: "svc_brand_new_key" }),
      { when: "without a chat" },
    ),
    on.mutation(api.serviceRequests.requests.createBound, (side) => ({
      ...DETAILS, workspaceId: side.workspaceId, threadId: side.thread, requestKey: "svc_brand_new_key",
      expectedCreator: side.me.userId,
    })),
    on.mutation(
      api.serviceRequests.requests.createBound,
      (side) => ({
        ...REQUIRED, workspaceId: side.workspaceId, requestKey: "svc_brand_new_key", expectedCreator: side.me.userId,
      }),
      { when: "without a chat" },
    ),
    on.mutation(api.serviceRequests.requests.updateStatus, (side) => ({
      id: side.request, status: "contacted", note: "Left a message", expectedActorUserId: side.me.userId,
      expectedRevision: 1,
    })),
    on.mutation(
      api.serviceRequests.requests.updateStatus,
      (side) => ({ id: side.request, status: "contacted" }),
      { when: "from an old tab" },
    ),
    on.mutation(
      api.serviceRequests.requests.updateStatus,
      (side) => ({ id: side.request, status: "contacted", expectedActorUserId: side.me.userId, expectedRevision: 9 }),
      { when: "on a version that has moved on", acmeIsRefused: "STALE" },
    ),
    on.mutation(api.serviceRequests.requests.cancel, (side) => ({
      id: side.request, note: "Fixed in house", expectedActorUserId: side.me.userId, expectedRevision: 1,
    })),
    on.mutation(api.serviceRequests.requests.cancel, (side) => ({ id: side.request }), { when: "from an old tab" }),
  ],
});
