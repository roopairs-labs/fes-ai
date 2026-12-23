"use client";

import { IconCircleCheckFilled, IconLoader2 } from "@tabler/icons-react";
import { api } from "@whirl/backend/convex/_generated/api";
import { ConvexError } from "convex/values";
import { useAction, useConvexAuth } from "convex/react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";

import { FesLogo } from "@/components/fes-logo";
import { GREEN_TEXT } from "@/components/thread/fes/fes-ui";

type Outcome =
  | { state: "working" }
  | { state: "done"; name: string }
  | { state: "failed"; error: string };

/* Redeems the verifier session once auth is ready, tells the window that
   opened this one (the same `mcp-oauth` message the other sign-in popups
   send), and closes. Without an opener it offers the way back instead. */
export function VerifyConnector() {
  const sessionUri = useSearchParams().get("session_uri");
  const { isAuthenticated, isLoading } = useConvexAuth();
  const complete = useAction(api.connectors.flow.completeVerifiedAuth);
  const [outcome, setOutcome] = useState<Outcome>({ state: "working" });
  const started = useRef(false);

  useEffect(() => {
    if (isLoading || started.current) return;
    started.current = true;
    const finish = (result: Outcome) => {
      setOutcome(result);
      if (result.state === "working" || !window.opener) return;
      window.opener.postMessage(
        result.state === "done"
          ? { type: "mcp-oauth", ok: true, name: result.name }
          : { type: "mcp-oauth", ok: false, error: result.error },
        window.location.origin,
      );
      window.close();
    };
    if (!sessionUri) {
      finish({ state: "failed", error: "This sign-in link is missing its session." });
      return;
    }
    if (!isAuthenticated) {
      finish({ state: "failed", error: "Sign in to FES AI, then connect again." });
      return;
    }
    complete({ sessionUri })
      .then(({ name }) => finish({ state: "done", name }))
      .catch((error: unknown) =>
        finish({
          state: "failed",
          error:
            error instanceof ConvexError && typeof error.data === "string"
              ? error.data
              : "Couldn't finish connecting. Try again from Settings.",
        }),
      );
  }, [complete, isAuthenticated, isLoading, sessionUri]);

  return (
    <div className="flex min-h-dvh items-center justify-center bg-background px-4 py-10">
      <div className="flex w-full max-w-sm flex-col items-center gap-5 rounded-xl bg-popover px-6 py-10 ring-1 ring-border">
        <FesLogo size={36} />
        <div className="flex flex-col items-center gap-1 text-center">
          <h1 className="text-lg font-semibold tracking-tight">
            {outcome.state === "working"
              ? "Finishing your connection"
              : outcome.state === "done"
                ? `Connected to ${outcome.name}`
                : "Couldn't connect"}
          </h1>
          <p className="text-sm text-muted-foreground">
            {outcome.state === "working"
              ? "Checking it's really you…"
              : outcome.state === "done"
                ? "You can close this window and head back to FES AI."
                : outcome.error}
          </p>
        </div>
        {outcome.state === "working" ? (
          <IconLoader2 size={18} className="animate-spin text-muted-foreground" />
        ) : outcome.state === "done" ? (
          <IconCircleCheckFilled size={20} className={GREEN_TEXT} />
        ) : (
          <Link href="/settings/connectors" className="text-sm font-medium underline-offset-4 hover:underline">
            Back to Settings
          </Link>
        )}
      </div>
    </div>
  );
}
