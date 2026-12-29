"use client";

import { useLayoutEffect, useRef } from "react";
import { IconGripVertical, IconPlayerPauseFilled } from "@tabler/icons-react";
import type { Connection } from "@whirl/backend/convex/aiPlans/order";
import { Reorder, useDragControls, useReducedMotion } from "motion/react";

import { connectionName } from "./connection-name";

/* One plan or key in the list. The grip drags it, and moves it with the up and
   down arrow keys. */
export function OrderItem({
  connection,
  index,
  count,
  hintId,
  onMove,
  onDrop,
}: {
  connection: Connection;
  index: number;
  count: number;
  /** Says how to work the grip. */
  hintId: string;
  onMove: (by: -1 | 1) => void;
  onDrop: () => void;
}) {
  const drag = useDragControls();
  const reduceMotion = useReducedMotion();
  const grip = useRef<HTMLButtonElement>(null);
  const moved = useRef(false);
  const name = connectionName(connection);

  /* A row that is moved in the page can lose the keyboard's focus. */
  useLayoutEffect(() => {
    if (!moved.current) return;
    moved.current = false;
    grip.current?.focus({ preventScroll: true });
  }, [index]);

  return (
    <Reorder.Item
      value={connection.provider}
      dragListener={false}
      dragControls={drag}
      onDragEnd={onDrop}
      transition={reduceMotion ? { duration: 0 } : undefined}
      className="relative flex items-center gap-2 border-border bg-background py-2 pr-4 pl-2 not-first:border-t"
    >
      <button
        ref={grip}
        type="button"
        aria-label={`Move ${name}, ${index + 1} of ${count}`}
        aria-describedby={hintId}
        onPointerDown={(event) => {
          /* Or the drag would select the words it passes over. */
          event.preventDefault();
          event.currentTarget.focus({ preventScroll: true });
          drag.start(event);
        }}
        onKeyDown={(event) => {
          const by = event.key === "ArrowUp" ? -1 : event.key === "ArrowDown" ? 1 : null;
          if (by === null) return;
          event.preventDefault();
          moved.current = index + by >= 0 && index + by < count;
          onMove(by);
        }}
        className="flex size-8 shrink-0 cursor-grab touch-none items-center justify-center rounded-lg text-muted-foreground transition-colors duration-100 hover:bg-accent hover:text-foreground active:cursor-grabbing"
      >
        <IconGripVertical size={16} />
      </button>
      <span className="min-w-0 flex-1 truncate text-sm font-medium">{name}</span>
      {connection.paused && (
        <span className="flex shrink-0 items-center gap-1 text-[13px] text-muted-foreground">
          <IconPlayerPauseFilled size={11} aria-hidden />
          Paused
        </span>
      )}
    </Reorder.Item>
  );
}
