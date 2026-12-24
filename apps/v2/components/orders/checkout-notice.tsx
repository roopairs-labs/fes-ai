import { IconHandClick } from "@tabler/icons-react";

/* The one promise purchasing has to keep plain: FES AI never checks out on
   its own. A person buys it on the store's site and records what happened. */

export const MANUAL_CHECKOUT_COPY =
  "FES AI doesn't place orders or charge anyone. After approval, an approver buys it on the store's site and records the order number here.";

export function ManualCheckoutNote({ className = "" }: { className?: string }) {
  return (
    <p className={`flex items-start gap-2 text-[12px]/5 text-muted-foreground ${className}`}>
      <IconHandClick size={14} className="mt-0.5 shrink-0" />
      <span>
        <span className="font-medium text-foreground">Not automatic checkout.</span>{" "}
        {MANUAL_CHECKOUT_COPY}
      </span>
    </p>
  );
}
