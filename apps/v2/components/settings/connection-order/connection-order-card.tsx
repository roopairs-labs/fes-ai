"use client";

import { useId, useState } from "react";
import type { ConnectionProvider } from "@whirl/backend/convex/aiPlans/tables";
import { Reorder } from "motion/react";

import { SectionErrorFallback } from "@/components/errors/section-error-boundary";
import { SettingsCard, SettingsGroupHeader } from "../settings-rows";
import { connectionName } from "./connection-name";
import { OrderItem } from "./order-item";
import { useConnectionOrder } from "./use-connection-order";

/* Settings > Models: the order of a person's plans and keys. There once they
   have two to put in order. */
export function ConnectionOrderCard() {
  const { connections, order, loaded, failed, retry, save } = useConnectionOrder();
  /* The order while something is being dragged. */
  const [dragged, setDragged] = useState<ConnectionProvider[] | null>(null);
  const [said, setSaid] = useState("");
  const hintId = useId();

  if (failed) {
    return (
      <div className="mb-4">
        <SectionErrorFallback label="The order of your plans and keys" variant="inline" onRetry={retry} />
      </div>
    );
  }
  if (connections.length < 2) return null;

  /* One added or removed in the middle of a drag ends it. */
  const holds = dragged?.length === order.length && order.every((provider) => dragged.includes(provider));
  const shown = holds ? dragged : order;

  const move = (from: number, by: -1 | 1) => {
    const to = from + by;
    if (!loaded || to < 0 || to >= shown.length) return;
    const next = [...shown];
    next.splice(to, 0, ...next.splice(from, 1));
    save(next);
    const moved = connections.find((entry) => entry.provider === shown[from])!;
    setSaid(`${connectionName(moved)} is now ${to + 1} of ${next.length}.`);
  };

  const drop = () => {
    if (loaded && holds && dragged.some((provider, index) => provider !== order[index])) save(dragged);
    setDragged(null);
  };

  return (
    <div className="mb-6">
      <SettingsGroupHeader
        title="Order"
        description="Arrange your plans and keys. The model menu lists your plans in this order."
      />
      <SettingsCard className="overflow-hidden">
        <Reorder.Group as="ul" axis="y" values={shown} onReorder={setDragged}>
          {shown.map((provider, index) => (
            <OrderItem
              key={provider}
              connection={connections.find((entry) => entry.provider === provider)!}
              index={index}
              count={shown.length}
              hintId={hintId}
              onMove={(by) => move(index, by)}
              onDrop={drop}
            />
          ))}
        </Reorder.Group>
      </SettingsCard>
      <p id={hintId} className="sr-only">
        Drag, or use the up and down arrow keys.
      </p>
      <p role="status" className="sr-only">
        {said}
      </p>
    </div>
  );
}
