import type { Metadata } from "next";
import Link from "next/link";

import { FesLogo } from "@/components/fes-logo";
import { Button } from "@/components/ui/button";

export const metadata: Metadata = { title: "Page not found · FES AI" };

/* Any address the app doesn't have. It wears the same frame as a shared
   link that no longer works, so every dead end looks like FES AI and has a
   way back. */
export default function NotFound() {
  return (
    <div className="flex h-dvh w-full flex-col bg-background p-2">
      <main className="raised flex min-h-0 flex-1 flex-col items-center justify-center gap-4 rounded-lg border border-border bg-surface px-6 text-center">
        <FesLogo size={32} />
        <div>
          <h1 className="text-[15px]/5 font-medium">Page not found</h1>
          <p className="mt-1 text-[13px]/5 text-muted-foreground">
            The address may be mistyped, or the page may have moved.
          </p>
        </div>
        <Button nativeButton={false} render={<Link href="/" />}>
          Go to FES AI
        </Button>
      </main>
    </div>
  );
}
