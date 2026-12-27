"use client";

import { IconCircleCheckFilled, IconLoader2 } from "@tabler/icons-react";
import { api } from "@whirl/backend/convex/_generated/api";
import { useAction, useConvexAuth } from "convex/react";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";

import { FesLogo } from "@/components/fes-logo";
import { GREEN_TEXT } from "@/components/thread/fes/fes-ui";
import { errorText } from "@/lib/integrations-data";
import { readSignInReturn } from "@/lib/sign-in-return";

type Result = { ok: true; name: string } | { ok: false; error: string };

/* Finishes the sign-in once auth is ready, tells the window that opened this
   one (the same `mcp-oauth` message the other sign-in popups send), and
   closes. Without an opener it offers the way back instead. */
export function VerifyConnector() {
  const { isAuthenticated, isLoading } = useConvexAuth();
  const finishConnector = useAction(api.connectors.flow.completeVerifiedAuth);
  const finishPastedKey = useAction(api.connectors.finish.finishConnection);
  const finishServer = useAction(api.mcpOAuthFlow.finishOAuth);
  /** Null while the sign-in is being finished. */
  const [outcome, setOutcome] = useState<(Result & { settings: string }) | null>(null);
  const started = useRef(false);

  useEffect(() => {
    if (isLoading || started.current) return;
    started.current = true;

    const signIn = readSignInReturn(window.location);
    const isServer = signIn?.flow === "server";
    // What our callbacks send works once, so it shouldn't stay in the address
    // or the history.
    if (signIn && signIn.flow !== "composio") {
      window.history.replaceState(null, "", window.location.pathname);
    }

    const finish = (result: Result) => {
      setOutcome({
        ...result,
        settings: isServer ? "/settings/integrations" : "/settings/connectors",
      });
      if (!window.opener) return;
      window.opener.postMessage({ type: "mcp-oauth", ...result }, window.location.origin);
      window.close();
    };
    if (!signIn) {
      finish({
        ok: false,
        error: "This link was already used or is incomplete. Check the connection in Settings.",
      });
      return;
    }
    if (!isAuthenticated) {
      finish({ ok: false, error: "Sign in to FES AI, then connect again." });
      return;
    }
    const finishing =
      signIn.flow === "server"
        ? finishServer({ state: signIn.state, code: signIn.code, iss: signIn.iss })
        : signIn.flow === "connector"
          ? finishPastedKey({ serverId: signIn.server, attemptId: signIn.attempt })
          : finishConnector({ sessionUri: signIn.sessionUri });
    finishing
      .then(({ name }) => finish({ ok: true, name }))
      .catch((error: unknown) =>
        finish({
          ok: false,
          error: errorText(error, "Couldn't finish connecting. Try again from Settings."),
        }),
      );
  }, [finishConnector, finishPastedKey, finishServer, isAuthenticated, isLoading]);

  return (
    <div className="flex min-h-dvh items-center justify-center bg-background px-4 py-10">
      <div className="flex w-full max-w-sm flex-col items-center gap-5 rounded-xl bg-popover px-6 py-10 ring-1 ring-border">
        <FesLogo size={36} />
        <div role="status" className="flex flex-col items-center gap-1 text-center">
          <h1 className="text-lg font-semibold tracking-tight">
            {!outcome
              ? "Finishing your connection"
              : outcome.ok
                ? `Connected to ${outcome.name}`
                : "Couldn't connect"}
          </h1>
          <p className="text-sm text-balance text-muted-foreground">
            {!outcome
              ? "Checking it's really you…"
              : outcome.ok
                ? "You can close this window and head back to FES AI."
                : outcome.error}
          </p>
        </div>
        {!outcome ? (
          <IconLoader2 size={18} className="animate-spin text-muted-foreground" />
        ) : (
          <>
            {outcome.ok && <IconCircleCheckFilled size={20} className={GREEN_TEXT} />}
            <Link
              href={outcome.settings}
              className="text-sm font-medium underline-offset-4 hover:underline"
            >
              Back to Settings
            </Link>
          </>
        )}
      </div>
    </div>
  );
}
