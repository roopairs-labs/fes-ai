"use client";

import { useEffect, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import { IconTrash } from "@tabler/icons-react";

import { Button } from "@/components/ui/button";
import { overlayOpen } from "@/lib/open-overlay";

/* What a press beside the question can be meant for. */
const CONTROL = "button, a, input, textarea, select, label";

/* A trash icon that turns into a real "Remove?" on the first press. The
   question waits for as long as someone needs, and goes once they move on: a
   press anywhere else, Tab, Escape or leaving the page. (Not a blur: Safari sends one while you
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

  /* A page that's left stays mounted off screen, so without this the question
     would still be waiting there on the way back. */
  const pathname = usePathname();
  const [page, setPage] = useState(pathname);
  if (page !== pathname) {
    setPage(pathname);
    setArmed(false);
  }

  useEffect(() => {
    if (!armed) return;
    const onPress = ({ type, target }: MouseEvent) => {
      if (!(target instanceof Element) || button.current?.contains(target)) return;
      /* The trash can is narrower than the question, so the button next to it
         moves. It gets its click first, or the click would miss. */
      if (type === "pointerdown" && target.closest(CONTROL)) return;
      setArmed(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" && event.key !== "Tab") return;
      /* Search, a menu or a window on top takes the key itself. */
      if (event.defaultPrevented || overlayOpen(button.current?.closest("[role='dialog']"))) return;
      /* Or Escape would close Settings too. */
      if (event.key === "Escape") event.preventDefault();
      setArmed(false);
    };
    document.addEventListener("pointerdown", onPress, true);
    document.addEventListener("click", onPress, true);
    /* Before whatever is on top closes itself, so it can still be seen. */
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("pointerdown", onPress, true);
      document.removeEventListener("click", onPress, true);
      document.removeEventListener("keydown", onKeyDown, true);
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
