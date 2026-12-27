"use client";

import { useEffect, useRef, useState } from "react";
import { IconTrash } from "@tabler/icons-react";

import { Button } from "@/components/ui/button";

/* A trash icon that turns into a real "Remove?" on the first press. The
   question waits for as long as someone needs, and goes once they move on: a
   press anywhere else, Tab or Escape. (Not a blur: Safari sends one while you
   press the button itself.) The settings pane's answer to a confirm dialog for
   single-row deletions — cheap enough to undo that a modal would be overkill. */
export function ArmRemoveButton({
  label,
  verb = "Remove",
  disabled,
  onRemove,
}: {
  /** What's being removed — becomes the icon button's accessible name. */
  label: string;
  /** What the button does to it, on the icon's name and on the second press. */
  verb?: string;
  disabled?: boolean;
  onRemove: () => void;
}) {
  const [armed, setArmed] = useState(false);
  const button = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!armed) return;
    const onPointerDown = ({ target }: PointerEvent) => {
      if (!button.current?.contains(target as Node)) setArmed(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" && event.key !== "Tab") return;
      /* Or Escape would close Settings too. */
      if (event.key === "Escape") event.preventDefault();
      setArmed(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [armed]);

  if (armed) {
    return (
      <Button
        ref={button}
        variant="destructive"
        size="sm"
        disabled={disabled}
        onClick={() => {
          setArmed(false);
          onRemove();
        }}
      >
        {verb}?
      </Button>
    );
  }

  return (
    <Button
      ref={button}
      variant="ghost"
      size="icon-sm"
      aria-label={`${verb} ${label}`}
      disabled={disabled}
      className="text-muted-foreground"
      onClick={() => setArmed(true)}
    >
      <IconTrash size={16} />
    </Button>
  );
}
