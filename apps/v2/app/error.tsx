"use client";

import { RouteError } from "@/components/errors/route-error";

/* Sits inside the root layout (providers stay mounted) and wraps the app
   shell layout, which an error.tsx inside (shell) could not catch. */
export default function AppError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return <RouteError error={error} reset={reset} region="app" />;
}
