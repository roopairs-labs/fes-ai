import { IconEyeOff } from "@tabler/icons-react";

import { HIDDEN_IN_SHARED_CHATS } from "@/lib/share";
import { DetailChip } from "./detail-chip";

/** Stands where a shared chat leaves a card out, so words such as "the list
 *  above" don't point at nothing. */
export function LeftOutCard({ name }: { name: string }) {
  return (
    <div className="mb-2">
      <DetailChip
        icon={<IconEyeOff size={20} stroke={1.8} className="shrink-0 text-muted-foreground" />}
        name={name}
        detail={HIDDEN_IN_SHARED_CHATS}
      />
    </div>
  );
}
