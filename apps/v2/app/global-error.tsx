"use client";

import "./globals.css";

import { RouteError } from "@/components/errors/route-error";

/* Replaces the root layout when it fails, so it brings its own html/body. */
export default function GlobalError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <html lang="en">
      <body className="antialiased">
        <RouteError error={error} reset={reset} region="root" />
      </body>
    </html>
  );
}
