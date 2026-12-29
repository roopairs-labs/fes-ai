import { IconPlayerPauseFilled } from "@tabler/icons-react";

import { Button } from "@/components/ui/button";

/* Turns a saved plan or key off and on again. One button either way, so the
   keyboard's focus stays put when it changes. */
export function PauseButton({
  label,
  paused,
  onChange,
}: {
  /** What's being paused, for the button's accessible name. */
  label: string;
  paused: boolean;
  onChange: (paused: boolean) => void;
}) {
  return (
    <Button
      variant={paused ? "secondary" : "ghost"}
      size={paused ? "sm" : "icon-sm"}
      aria-label={`${paused ? "Resume" : "Pause"} ${label}`}
      className={paused ? undefined : "text-muted-foreground"}
      onClick={() => onChange(!paused)}
    >
      {paused ? "Resume" : <IconPlayerPauseFilled size={16} />}
    </Button>
  );
}
