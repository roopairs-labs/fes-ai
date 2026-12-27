"use client";

import { useEffect, useRef, useState } from "react";
import { useAction } from "convex/react";
import { IconArrowLeft, IconKeyFilled, IconTool } from "@tabler/icons-react";

import { api } from "@whirl/backend/convex/_generated/api";
import { IntegrationLogo } from "@/components/integration-logo";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  errorText,
  openAuthPopup,
  useOAuthResult,
  type StoreIntegration,
} from "@/lib/integrations-data";
import { useModelAccess } from "@/lib/model-access";
import { ensureInstalled, needsSignInFlow } from "@/lib/store-install";
import { useView } from "@/lib/view";
import {
  CopyLinkButton,
  ListingChip,
  ListingIdentity,
  ModalCloseButton,
  Spinner,
  StepHint,
  StoreModal,
  SuccessStep,
} from "./modal-bits";

/* The install journey, one card, several steps — each step is a full page
   of the card and the card slides between them:
     details → (apiKey: fill fields) or (oauth: wait for the popup) → done.
   "none" integrations hop straight from details to done. Errors land
   inline on the step they belong to, never in a toast you might miss. */
type Step = "details" | "apiKey" | "oauth" | "done";

export function IntegrationInstallModal({
  integration,
  onClose,
  /** Signed-out mode: set to intercept installs with the sign-in modal. */
  onRequireAuth,
}: {
  integration: StoreIntegration | null;
  onClose: () => void;
  onRequireAuth?: () => void;
}) {
  const install = useAction(api.integrationStore.install);
  const startOAuth = useAction(api.mcpOAuthFlow.startOAuth);
  const startComposio = useAction(api.integrationStore.startComposioConnect);
  const reconnect = useAction(api.connectors.flow.reconnect);
  const { isPaid } = useModelAccess();
  const { openPricing } = useView();

  const [step, setStep] = useState<Step>("details");
  const [busy, setBusy] = useState(false);
  const [secrets, setSecrets] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);

  const open = integration !== null;
  /* The dialog's exit animation still shows content after the caller nulls
     the listing — latch the last one so the card never blanks mid-close.
     Latched on commit, not during render: the latch is only ever read once
     `integration` has gone null, which is at least a commit later, so an
     effect is early enough — and a render React discards can't leave the
     wrong listing behind to flash on the way out. */
  const lastRef = useRef<StoreIntegration | null>(null);
  useEffect(() => {
    if (integration) lastRef.current = integration;
  }, [integration]);
  const listing = integration ?? lastRef.current;

  // Fresh slate whenever a different listing opens.
  useEffect(() => {
    if (!open) return;
    setStep("details");
    setBusy(false);
    setSecrets({});
    setError(null);
  }, [open, integration?.id]);

  // The OAuth popup posts back through its opener; while the waiting step
  // is up, that message is ours. Until our own sign-in page is in it, it can
  // still be about the app before this one.
  useOAuthResult(({ ok, error: message }) => {
    if (step !== "oauth" || busy) return;
    if (ok) setStep("done");
    else setError(message ?? "The sign-in didn't finish. Try again.");
  });

  // Some sign-in pages cut the popup off from its opener, and then no message
  // comes. The connection still shows up on the listing.
  const connected = integration?.installedConnected === true;
  useEffect(() => {
    if (connected) setStep((current) => (current === "oauth" ? "done" : current));
  }, [connected]);

  const signIn = async () => {
    if (!listing) return;
    setError(null);
    setBusy(true);
    setStep("oauth");
    let added = false;
    try {
      const opened = await openAuthPopup(async () => {
        const id = await ensureInstalled(listing, { install, reconnect });
        added = true;
        // Composio-backed listings sign in through Composio's hosted link
        // flow; everything else runs MCP-spec OAuth. Same popup, same
        // callback dialect.
        return listing.composioConnect
          ? (await startComposio({ id })).redirectUrl
          : (await startOAuth({ id })).authorizationUrl;
      });
      if (!opened) setError("The sign-in window was closed.");
    } catch (cause) {
      if (!added) setStep("details");
      setError(
        errorText(
          cause,
          added ? "Couldn't start the sign-in. Try again." : "Couldn't install that. Try again.",
        ),
      );
    } finally {
      setBusy(false);
    }
  };

  const onInstall = async () => {
    if (!listing || busy) return;
    if (onRequireAuth) {
      onRequireAuth();
      return;
    }
    setError(null);
    if (listing.authMode === "apiKey") {
      setStep("apiKey");
      return;
    }
    if (needsSignInFlow(listing)) return signIn();
    setBusy(true);
    try {
      await ensureInstalled(listing, { install, reconnect });
      setStep("done");
    } catch (cause) {
      setError(errorText(cause, "Couldn't install that. Try again."));
    } finally {
      setBusy(false);
    }
  };

  const onSubmitSecrets = async () => {
    if (!listing || busy) return;
    const filled = listing.authFields.map((field) => ({
      key: field.key,
      value: (secrets[field.key] ?? "").trim(),
    }));
    if (filled.some((field) => !field.value)) {
      setError("Fill in every field first.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await install({ id: listing.id, secrets: filled });
      setStep("done");
    } catch (cause) {
      setError(errorText(cause, "Couldn't install that. Try again."));
    } finally {
      setBusy(false);
    }
  };

  if (!listing) return null;

  const installed = listing.installedConnected;
  // An install that never finished connecting: offer to pick it up.
  const pendingAuth = listing.installedServerId !== null && !installed;
  const locked = isPaid === false && !installed;

  return (
    <StoreModal
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      ariaLabel={listing.name}
      step={step}
      buttons={
        <>
          {step === "details" && (
            <CopyLinkButton
              url={`${window.location.origin}/integrations?i=${encodeURIComponent(listing.id)}`}
            />
          )}
          <ModalCloseButton onClose={onClose} />
        </>
      }
    >
      {step === "details" && (
        <div className="flex flex-col">
          <ListingIdentity
            name={listing.name}
            author={listing.author}
            verified={listing.verified}
            logoUrl={listing.logoUrl}
            iconSvg={listing.iconSvg}
            description={listing.description}
            chips={
              <>
                {listing.toolCount > 0 && (
                  <ListingChip>
                    <IconTool size={12} stroke={2} />
                    {listing.toolCount}{" "}
                    {listing.toolCount === 1 ? "tool" : "tools"}
                  </ListingChip>
                )}
                {(listing.authMode !== "none" || listing.composioConnect) && (
                  <ListingChip>
                    <IconKeyFilled size={12} />
                    {listing.authMode === "apiKey"
                      ? "Needs an API key"
                      : "Sign in to connect"}
                  </ListingChip>
                )}
              </>
            }
          />
          <div className="px-6 pt-5 pb-6">
            {locked ? (
              <Button
                className="h-10 w-full"
                onClick={() => {
                  onClose();
                  openPricing();
                }}
              >
                See plans
              </Button>
            ) : (
              <Button
                className="h-10 w-full"
                disabled={busy || installed}
                onClick={() => void onInstall()}
              >
                {busy && <Spinner />}
                {installed
                  ? "Installed"
                  : pendingAuth
                    ? "Finish connecting"
                    : "Install"}
              </Button>
            )}
            {error ? (
              <StepHint tone="warn">{error}</StepHint>
            ) : locked ? (
              <StepHint>Integrations are part of the paid plan.</StepHint>
            ) : installed ? (
              <StepHint>Mention it in any chat to put it to work.</StepHint>
            ) : needsSignInFlow(listing) ? (
              <StepHint>
                The only window that opens is their own sign-in.
              </StepHint>
            ) : listing.authMode === "apiKey" ? (
              <StepHint>You'll paste a key on the next step.</StepHint>
            ) : (
              <StepHint>No sign-in needed. One click and it's yours.</StepHint>
            )}
          </div>
        </div>
      )}

      {step === "apiKey" && (
        <div className="px-6 pt-8 pb-6">
          <div className="flex items-center gap-3">
            <IntegrationLogo
              name={listing.name}
              logoUrl={listing.logoUrl}
              iconSvg={listing.iconSvg}
              size={36}
            />
            <div className="min-w-0">
              <h2 className="truncate text-[15px] font-semibold tracking-tight">
                Connect {listing.name}
              </h2>
              <p className="text-xs text-muted-foreground/70">
                One quick step and it's yours
              </p>
            </div>
          </div>

          {listing.authInstructions && (
            <p className="mt-3.5 rounded-lg bg-well px-3 py-2.5 text-[12.5px] leading-relaxed break-words whitespace-pre-wrap text-muted-foreground shadow-[inset_0_0_0_1px_var(--well-outline),inset_0_1px_0_0_var(--well-highlight)]">
              {listing.authInstructions}
            </p>
          )}

          <form
            className="mt-4 flex flex-col gap-3 text-left"
            onSubmit={(event) => {
              event.preventDefault();
              void onSubmitSecrets();
            }}
          >
            {listing.authFields.map((field, index) => (
              <label key={field.key} className="flex flex-col gap-1.5">
                <span className="text-xs font-medium text-muted-foreground">
                  {field.label}
                </span>
                <Input
                  type="password"
                  autoComplete="off"
                  autoFocus={index === 0}
                  value={secrets[field.key] ?? ""}
                  onChange={(event) => {
                    setError(null);
                    setSecrets((prev) => ({
                      ...prev,
                      [field.key]: event.target.value,
                    }));
                  }}
                  placeholder="Paste it here"
                />
              </label>
            ))}
            {error && (
              <p role="alert" className="text-[12.5px] break-words text-destructive">
                {error}
              </p>
            )}
            <div className="mt-1 flex items-center gap-2">
              <Button
                type="button"
                variant="ghost"
                disabled={busy}
                onClick={() => {
                  setError(null);
                  setStep("details");
                }}
              >
                <IconArrowLeft size={14} stroke={2} />
                Back
              </Button>
              <Button type="submit" disabled={busy} className="h-9 flex-1">
                {busy && <Spinner />}
                Connect
              </Button>
            </div>
          </form>
          <StepHint>
            Stored encrypted, never shown to anyone. Not even you.
          </StepHint>
        </div>
      )}

      {step === "oauth" && (
        <div className="flex flex-col items-center px-6 pt-10 pb-6 text-center">
          <IntegrationLogo
            name={listing.name}
            logoUrl={listing.logoUrl}
            iconSvg={listing.iconSvg}
            size={52}
          />
          {error ? (
            <>
              <h2 className="mt-4 text-[15px] font-semibold tracking-tight">
                That didn't go through
              </h2>
              <p className="mt-1.5 max-w-xs break-words text-[13px] leading-relaxed text-muted-foreground">
                {error}
              </p>
              <Button className="mt-5 h-10 w-full" onClick={() => void signIn()}>
                Try signing in again
              </Button>
            </>
          ) : (
            <>
              <span className="mt-5 text-muted-foreground">
                <Spinner size={20} />
              </span>
              <h2 className="mt-4 text-[15px] font-semibold tracking-tight">
                Waiting for you to sign in
              </h2>
              <p className="mt-1.5 max-w-xs break-words text-[13px] leading-relaxed text-muted-foreground">
                Finish connecting {listing.name} in the window that opened.
              </p>
              <Button
                variant="secondary"
                className="mt-5 h-10 w-full"
                disabled={busy}
                onClick={() => void signIn()}
              >
                Open the window again
              </Button>
            </>
          )}
        </div>
      )}

      {step === "done" && (
        <SuccessStep
          title={`${listing.name} is in!`}
          body="FES AI can now use its tools in any chat. You can pause or disconnect it any time in Integrations."
          onDone={onClose}
        />
      )}
    </StoreModal>
  );
}
