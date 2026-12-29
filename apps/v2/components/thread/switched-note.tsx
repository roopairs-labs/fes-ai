import { IconArrowsExchange } from "@tabler/icons-react";
import type { ConnectionRef } from "@whirl/backend/convex/aiPlans/tables";

import type { SwitchedReply } from "@/lib/messages";
import { connectionName } from "../settings/connection-order/connection-name";

const theirs = (ref: ConnectionRef) => `your ${connectionName({ ...ref, paused: false })}`;

/** "Your ChatGPT plan ran out, so this used your OpenAI key." */
export function switchedWords({ ranOut, to }: SwitchedReply, failed: boolean) {
  const all = ranOut.map(theirs);
  const last = all.pop()!;
  const gone = all.length > 0 ? `${all.join(", ")} and ${last}` : last;
  const moved = to.kind === "credits" ? "your credits" : theirs(to);
  const words = `${gone} ran out, so this ${failed ? "moved to" : "used"} ${moved}.`;
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/* Under a reply that moved because a plan or key had nothing left. A note, not
   a warning: the person chose this in Settings > Models. */
export function SwitchedNote({ switched, failed }: { switched: SwitchedReply; failed: boolean }) {
  return (
    <p className="mt-2 flex items-start gap-1.5 text-[13px]/4 font-medium text-muted-foreground">
      <IconArrowsExchange size={13} className="mt-px shrink-0" />
      {switchedWords(switched, failed)}
    </p>
  );
}
