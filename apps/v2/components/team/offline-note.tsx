import type { ReactNode } from "react";

/** Why something they sent is still waiting. Its place stays on the page while
 *  there is nothing to say, so that a screen reader reads the words when they
 *  come. */
export function OfflineNote({ shown, children }: { shown: boolean; children: ReactNode }) {
  return (
    <div role="status" className="text-center text-sm text-balance text-muted-foreground">
      {shown && <p className="mt-3">{children}</p>}
    </div>
  );
}
