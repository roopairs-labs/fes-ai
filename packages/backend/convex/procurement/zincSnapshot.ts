import { z } from "zod";

import type {
  ZincDelivery,
  ZincOrderSnapshot,
  ZincOrderStatus,
  ZincShipment,
} from "./zincTypes";

/* Zinc's order JSON is parsed here and only the fields FES needs survive.
   Zinc adds fields and enum values within API v2, so statuses stay strings
   and unknown keys are dropped. The shipping address, team emails, payment
   ids, proof photo URLs and metadata are never copied out. */

const nullableString = z.string().nullable().optional();

const checkpointSchema = z.object({
  checkpoint_time: z.string(),
  status: z.string(),
  message: z.string(),
});

const trackingSchema = z.object({
  carrier: z.string(),
  tracking_number: z.string(),
  status: nullableString,
  estimated_delivery_date: nullableString,
  checkpoints: z.array(checkpointSchema).optional().default([]),
});

export const zincOrderWireSchema = z.object({
  id: z.string().min(1),
  status: z.string(),
  items: z.array(
    z.object({
      id: z.string(),
      url: z.string(),
      quantity: z.number(),
      status: z.string(),
    }),
  ),
  metadata: z.record(z.string(), z.unknown()).nullable().optional(),
  retailer_credentials_id: nullableString,
  job_result: z
    .object({
      error: nullableString,
      error_type: nullableString,
      price_components: z
        .object({ total: z.number().nullable().optional() })
        .nullable()
        .optional(),
    })
    .nullable()
    .optional(),
  merchant_order_ids: z.array(z.string()).optional().default([]),
  tracking_numbers: z.array(trackingSchema).optional().default([]),
  status_checked_at: nullableString,
  created_at: z.string(),
  updated_at: z.string(),
});

export type ZincOrderWire = z.infer<typeof zincOrderWireSchema>;

/* List rows are only used to find an order id. The sandbox list reported a
   retailer_credentials_id that GET /orders/{id} reports as null for the same
   order, so the single-order read stays the source of truth. */
export const zincOrderListWireSchema = z.object({
  orders: z.array(
    z.object({
      id: z.string().min(1),
      metadata: z.record(z.string(), z.unknown()).nullable().optional(),
    }),
  ),
});

const STATUS: Record<string, ZincOrderStatus> = {
  pending: "queued",
  in_progress: "placing",
  order_placed: "placed",
  order_failed: "failed",
  cancelled: "cancelled",
  cancelled_by_retailer: "cancelled_by_retailer",
};

const TERMINAL = new Set<ZincOrderStatus>([
  "placed",
  "failed",
  "cancelled",
  "cancelled_by_retailer",
]);

/** Zinc error codes are snake_case words; anything else is dropped, not echoed. */
export function safeZincCode(value: unknown): string | undefined {
  return typeof value === "string" && /^[a-z][a-z0-9_]{0,63}$/.test(value)
    ? value
    : undefined;
}

/** Sandbox timestamps arrive without a zone; Zinc documents them as UTC. */
function utc(value: string): string {
  return /(Z|[+-]\d{2}:?\d{2})$/.test(value) ? value : `${value}Z`;
}

function shipment(track: ZincOrderWire["tracking_numbers"][number]): ZincShipment {
  const latest = [...track.checkpoints].sort((a, b) =>
    utc(b.checkpoint_time).localeCompare(utc(a.checkpoint_time)),
  )[0];
  return {
    carrier: track.carrier.toLowerCase(),
    trackingNumber: track.tracking_number,
    status: track.status ?? null,
    estimatedDelivery: track.estimated_delivery_date ?? null,
    lastEventAt: latest ? utc(latest.checkpoint_time) : null,
    lastEventMessage: latest ? latest.message.slice(0, 200) : null,
  };
}

function delivery(status: ZincOrderStatus, shipments: ZincShipment[]): ZincDelivery {
  if (status !== "placed") return "none";
  if (shipments.length === 0) return "awaiting_tracking";
  if (shipments.some((s) => s.status === "undeliverable")) return "exception";
  const delivered = shipments.filter((s) => s.status === "delivered").length;
  if (delivered === shipments.length) return "delivered";
  return delivered > 0 ? "partially_delivered" : "in_transit";
}

export function toSnapshot(wire: ZincOrderWire): ZincOrderSnapshot {
  const status = STATUS[wire.status] ?? "unknown";
  const shipments = wire.tracking_numbers.map(shipment);
  const job = wire.job_result;
  return {
    mode: "test",
    placedOn: "zinc_sandbox_account",
    zincOrderId: wire.id,
    status,
    zincStatus: wire.status,
    terminal: TERMINAL.has(status),
    merchantOrderIds: wire.merchant_order_ids,
    totalCents: job?.price_components?.total ?? null,
    failure:
      status === "failed"
        ? {
            code: safeZincCode(job?.error_type) ?? "unknown",
            message: "Zinc couldn't place this test order.",
          }
        : null,
    items: wire.items.map(({ id, url, quantity, status }) => ({
      id,
      url,
      quantity,
      status,
    })),
    shipments,
    delivery: delivery(status, shipments),
    createdAt: utc(wire.created_at),
    updatedAt: utc(wire.updated_at),
    checkedAt: wire.status_checked_at ? utc(wire.status_checked_at) : null,
  };
}
