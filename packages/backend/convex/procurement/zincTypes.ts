/* The FES purchasing contract for Zinc (docs/fes/zinc-integration.md).
   Only Zinc test mode exists here: every value carries `mode: "test"` and
   `placedOn: "zinc_sandbox_account"`, so nothing built on it can pass for a
   live retailer order. A company's own retailer login needs Zinc Link, which
   is early access with no public API, so there is no route for it yet. */

export type ZincAccountRoute = { kind: "zinc_sandbox" };

export type ZincAddress = {
  firstName: string;
  lastName: string;
  addressLine1: string;
  addressLine2?: string;
  city: string;
  state?: string;
  postalCode: string;
  phoneNumber: string;
  /** ISO 3166-1 alpha-2, e.g. "US". */
  country: string;
};

export type ZincOrderIntent = {
  /** At most 36 characters. Persist it before calling and reuse it on every retry. */
  idempotencyKey: string;
  account: ZincAccountRoute;
  products: Array<{
    url: string;
    quantity: number;
    variant?: Array<{ label: string; value: string }>;
  }>;
  shippingAddress: ZincAddress;
  maxPriceCents: number;
  poNumber?: string;
};

export type ZincOrderStatus =
  | "queued"
  | "placing"
  | "placed"
  | "failed"
  | "cancelled"
  | "cancelled_by_retailer"
  | "unknown";

export type ZincDelivery =
  | "none"
  | "awaiting_tracking"
  | "in_transit"
  | "partially_delivered"
  | "delivered"
  | "exception";

export type ZincShipment = {
  carrier: string;
  trackingNumber: string;
  status: string | null;
  estimatedDelivery: string | null;
  lastEventAt: string | null;
  lastEventMessage: string | null;
};

/** A sanitized read of one Zinc order. No address, emails, payment ids or metadata. */
export type ZincOrderSnapshot = {
  mode: "test";
  placedOn: "zinc_sandbox_account";
  zincOrderId: string;
  status: ZincOrderStatus;
  zincStatus: string;
  terminal: boolean;
  merchantOrderIds: string[];
  totalCents: number | null;
  failure: { code: string; message: string } | null;
  items: Array<{ id: string; url: string; quantity: number; status: string }>;
  shipments: ZincShipment[];
  delivery: ZincDelivery;
  createdAt: string;
  updatedAt: string;
  checkedAt: string | null;
};

export type ZincPlacement = {
  mode: "test";
  placedOn: "zinc_sandbox_account";
  /** "recovered" means an earlier attempt with this key already created the order. */
  outcome: "created" | "recovered";
  order: ZincOrderSnapshot;
};

export type ZincErrorCode =
  | "live_mode_unsupported"
  | "invalid_key"
  | "invalid_intent"
  | "unauthorized"
  | "rejected"
  | "insufficient_funds"
  | "not_found"
  | "rate_limited"
  | "timeout"
  | "unreachable"
  | "server"
  | "bad_response"
  | "account_mismatch"
  | "submission_unconfirmed";

const RETRYABLE: ReadonlySet<ZincErrorCode> = new Set([
  "rate_limited",
  "timeout",
  "unreachable",
  "server",
  "submission_unconfirmed",
]);

/** Fixed, readable messages. Upstream wording never lands here; see `zincCode`. */
export class ZincError extends Error {
  readonly retryable: boolean;

  constructor(
    readonly code: ZincErrorCode,
    message: string,
    readonly zincCode?: string,
  ) {
    super(message);
    this.name = "ZincError";
    this.retryable = RETRYABLE.has(code);
  }
}
