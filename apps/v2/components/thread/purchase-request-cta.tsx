"use client";

import { IconChevronRight, IconShoppingCartFilled } from "@tabler/icons-react";

import type { PurchaseRequest } from "./purchase-request";
import { PurchaseReview, usePurchaseRequestsAllowed } from "./purchase-request-review";

export { purchaseRequestsAllowed } from "./purchase-request-review";

/* "Request purchase" under a user's own prompt, one per product link they
   asked to buy. Each opens the Orders request form in the chat, prefilled;
   only its Send for approval button files anything, and nothing is bought
   here. The assistant never draws these. Only mounted when the prompt
   actually parsed to a request, so the gate's hooks cost nothing on
   ordinary messages.

   Shown only in an ordinary, signed-in, saved thread of your own: never
   in a shared view, an incognito chat, or a locked chat, where it would
   either leak the chat or belong to someone else. */

export function PurchaseRequestCta({
  requests,
}: {
  requests: PurchaseRequest[];
}) {
  if (!usePurchaseRequestsAllowed()) return null;
  return <PurchaseRequestList requests={requests} />;
}

/** The triggers themselves, no gate: what the owner of the prompt sees. */
export function PurchaseRequestList({
  requests,
}: {
  requests: PurchaseRequest[];
}) {
  if (requests.length === 0) return null;
  return (
    <div className="flex w-full max-w-[85%] min-w-0 flex-col items-end gap-1.5">
      {requests.map((request) => (
        <PurchaseReview
          key={request.url}
          item={request}
          label={`Review request for ${request.qty} from ${request.vendorLabel}${request.title ? `: ${request.title}` : ""}`}
          className="w-72"
          alignEnd
        >
          {(open) => <RequestTrigger request={request} open={open} />}
        </PurchaseReview>
      ))}
      <p className="max-w-80 text-right text-[11.5px]/[15px] text-muted-foreground">
        Review it here, then send it for approval. Nothing is bought until an
        approver checks out on the store&apos;s site.
      </p>
    </div>
  );
}

function RequestTrigger({ request, open }: { request: PurchaseRequest; open: boolean }) {
  return (
    <span className="group/req flex w-full min-w-0 items-center gap-2.5 rounded-2xl bg-black/[0.05] px-3 py-2 transition-colors duration-150 hover:bg-black/[0.08] dark:bg-white/[0.06] dark:hover:bg-white/[0.09]">
      <IconShoppingCartFilled
        size={16}
        className="shrink-0 text-muted-foreground transition-colors duration-150 group-hover/req:text-foreground"
      />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[13px]/4.5 font-medium tabular-nums">
          Request {request.qty} × {request.vendorLabel} item
        </span>
        <span className="mt-0.5 block truncate text-[11.5px]/[14px] text-muted-foreground">
          {request.title ?? "Review before sending"}
        </span>
      </span>
      <IconChevronRight
        size={15}
        className={`shrink-0 text-muted-foreground transition-transform duration-150 ${open ? "rotate-90" : "group-hover/req:translate-x-0.5"}`}
      />
    </span>
  );
}
