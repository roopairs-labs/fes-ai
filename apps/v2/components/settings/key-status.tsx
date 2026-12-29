import {
  IconAlertTriangle,
  IconAlertTriangleFilled,
  IconCheck,
  IconLockFilled,
  IconPlayerPauseFilled,
} from "@tabler/icons-react";
import type { ModelKeyView } from "@whirl/backend/convex/modelKeys/manage";
import { KEY_PROVIDERS } from "@whirl/backend/convex/modelKeys/providers";

import { formatRelative } from "@/lib/relative-time";

/** One line on where a saved key stands. The words say it; the color only
 *  helps. */
export function KeyStatus({ saved, workspaceOff }: { saved: ModelKeyView; workspaceOff?: boolean }) {
  const ending = <span>Ends in {saved.last4}</span>;
  if (workspaceOff) {
    return (
      <>
        {ending} ·{" "}
        <span>
          <IconLockFilled size={11} className="mr-0.5 -mt-px inline" />
          Not in use
        </span>
      </>
    );
  }
  if (saved.paused) {
    return (
      <>
        {ending} ·{" "}
        <span>
          <IconPlayerPauseFilled size={11} className="mr-0.5 -mt-px inline" />
          Paused
        </span>
      </>
    );
  }
  if (saved.status === "valid") {
    return (
      <>
        {ending} ·{" "}
        <span className="text-emerald-600 dark:text-emerald-400">
          <IconCheck size={11} className="mr-0.5 -mt-px inline" />
          {saved.verifiedAt
            ? `Working, checked ${formatRelative(saved.verifiedAt)}`
            : "Working"}
        </span>
      </>
    );
  }
  if (saved.status === "invalid") {
    return (
      <>
        {ending} ·{" "}
        <span className="text-destructive">
          <IconAlertTriangleFilled size={11} className="mr-0.5 -mt-px inline" />
          {KEY_PROVIDERS[saved.provider].name} turned this key down
        </span>
      </>
    );
  }
  return (
    <>
      {ending} ·{" "}
      <span className="text-amber-600 dark:text-amber-400">
        <IconAlertTriangle size={11} className="mr-0.5 -mt-px inline" />
        Not checked yet
      </span>
    </>
  );
}
