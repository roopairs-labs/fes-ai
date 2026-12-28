import { Button } from "@/components/ui/button";

/** A line under a document about what happened to someone's changes. */
export function DocumentNotice({
  text,
  action,
  onAction,
}: {
  text: string;
  action: string;
  onAction: () => void;
}) {
  return (
    <div
      role="alert"
      className="flex shrink-0 flex-wrap items-center justify-end gap-x-3 border-t border-border py-1.5 pr-2 pl-4 text-[12px]/5"
    >
      <span className="min-w-48 flex-1">{text}</span>
      <Button variant="ghost" size="sm" onClick={onAction}>
        {action}
      </Button>
    </div>
  );
}
