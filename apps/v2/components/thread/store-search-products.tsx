"use client";

import type { StoreAnswer } from "@whirl/backend/convex/storeSearch/types";

import { PurchaseReview, usePurchaseRequestsAllowed } from "./purchase-request-review";
import { ProductList, ROW_BUTTON } from "./store-search-list";

/** The products on a card in the chat. Each can start a purchase request,
 *  unless Orders is off for this person. */
export function StoreProducts({
  term,
  stores,
  quantity,
}: {
  term: string;
  stores: readonly StoreAnswer[];
  quantity: number;
}) {
  const canRequest = usePurchaseRequestsAllowed();
  return (
    <ProductList
      term={term}
      stores={stores}
      action={({ url, title }) =>
        canRequest && (
          <PurchaseReview
            item={{ url, title, qty: quantity }}
            label={`Request purchase: ${title}`}
            alignEnd
            className={ROW_BUTTON}
          >
            Request purchase
          </PurchaseReview>
        )
      }
    />
  );
}
