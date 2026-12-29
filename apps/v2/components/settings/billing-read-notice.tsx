import { IconRefresh } from "@tabler/icons-react";

import { Button } from "@/components/ui/button";

export function BillingReadNotice({
  message,
  onRetry,
}: {
  message: string;
  onRetry?: () => void;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-surface p-4 ring-1 ring-border">
      <p role="status" className="text-sm text-muted-foreground">
        {message}
      </p>
      {onRetry && (
        <Button variant="secondary" onClick={onRetry}>
          <IconRefresh size={16} />
          Try again
        </Button>
      )}
    </div>
  );
}
