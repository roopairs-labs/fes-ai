"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { IconLink } from "@tabler/icons-react";
import { useConvexAuth, useMutation, useQueries } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { ConvexError } from "convex/values";
import { api } from "@whirl/backend/convex/_generated/api";
import type { Id } from "@whirl/backend/convex/_generated/dataModel";
import type { AppRecordInput } from "@whirl/backend/convex/appRecords/value";

import { AuthModal } from "@/components/auth/auth-modal";
import { AccessGate } from "@/components/team/access-gate-connected";
import { Button } from "@/components/ui/button";

const fields = ["endpoint", "kind", "id", "label", "url"] as const;

function recordError(error: unknown, fallback: string) {
  return error instanceof ConvexError && typeof error.data === "string" ? error.data : fallback;
}

function subscribe(onChange: () => void) {
  window.addEventListener("hashchange", onChange);
  return () => window.removeEventListener("hashchange", onChange);
}

function readInput(hash: string): AppRecordInput | null {
  if (!hash || hash.length > 14_000) return null;
  const params = new URLSearchParams(hash.slice(1));
  const [endpoint, kind, id, label, url] = fields.map((field) => params.getAll(field));
  if ([endpoint, kind, id, label, url].some((values) => values.length !== 1 || !values[0])) return null;
  return { endpoint: endpoint[0], kind: kind[0], id: id[0], label: label[0], url: url[0] };
}

function Confirmation({ input }: { input: AppRecordInput }) {
  const router = useRouter();
  const create = useMutation(api.appRecords.openFromRecord);
  const requests = useMemo(() => ({
    review: { query: api.appRecords.preview, args: { record: input } },
  }), [input]);
  const review = useQueries(requests).review as FunctionReturnType<typeof api.appRecords.preview> | Error | undefined;
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();
  const submitting = useRef(false);
  const active = useRef(true);
  useEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);

  async function confirm(serverId: Id<"mcpServers">) {
    if (submitting.current) return;
    submitting.current = true;
    setPending(true);
    setError(undefined);
    try {
      const { threadId } = await create({ serverId, record: input });
      if (active.current) router.replace(`/thread/${threadId}`);
    } catch (failure) {
      submitting.current = false;
      if (!active.current) return;
      setPending(false);
      setError(recordError(failure, "Couldn't start the chat. Check your connection and try again."));
    }
  }

  if (!review) return <p role="status" className="text-muted-foreground">Checking your connection…</p>;
  if (review instanceof Error) {
    return <p role="alert">{recordError(review, "Couldn't check your connection. Reload this page to try again.")}</p>;
  }
  if (!review.ok) return <p role="alert">{review.reason}</p>;

  return (
    <>
      <p className="text-sm text-muted-foreground">
        Attach this record to a new chat. No message will be sent.
      </p>
      <dl className="space-y-3 rounded-lg border border-border bg-surface p-4 text-sm">
        <div>
          <dt className="text-muted-foreground">Connected app</dt>
          <dd className="font-medium wrap-anywhere"><bdi>{review.serverName}</bdi></dd>
        </div>
        <div>
          <dt className="text-muted-foreground">Record</dt>
          <dd className="font-medium wrap-anywhere"><bdi>{review.record.label}</bdi></dd>
          <dd className="wrap-anywhere"><bdi>{review.record.kind}</bdi> · <bdi>{review.record.id}</bdi></dd>
        </div>
        <div>
          <dt className="text-muted-foreground">Record link</dt>
          <dd className="wrap-anywhere"><bdi>{review.record.url}</bdi></dd>
        </div>
      </dl>
      <Button type="button" disabled={pending} onClick={() => void confirm(review.serverId)}>
        {pending ? "Starting chat…" : "Start chat with record"}
      </Button>
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    </>
  );
}

function RecordReviewContent() {
  const { isAuthenticated } = useConvexAuth();
  const [signIn, setSignIn] = useState(false);
  const hash = useSyncExternalStore(subscribe, () => window.location.hash, () => null);
  const input = useMemo(() => hash ? readInput(hash) : null, [hash]);

  return (
    <main className="flex min-h-dvh items-center justify-center bg-background px-5 py-10">
      <section aria-labelledby="record-review-title" className="w-full max-w-sm min-w-0 space-y-4">
        <IconLink size={24} aria-hidden="true" />
        <h1 id="record-review-title" className="text-xl font-semibold">Open a chat from a record</h1>
        {!isAuthenticated ? (
          <>
            <p className="text-sm text-muted-foreground">Sign in to check your connection before attaching this record.</p>
            <Button type="button" onClick={() => setSignIn(true)}>Sign in</Button>
            {signIn && <AuthModal open onOpenChange={setSignIn} />}
          </>
        ) : hash === null ? (
          <p role="status" className="text-muted-foreground">Reading record link…</p>
        ) : input ? (
          <Confirmation key={hash} input={input} />
        ) : (
          <p role="alert">This record link is incomplete or invalid.</p>
        )}
        <div>
          <Link prefetch={false} href="/" className="rounded-sm text-sm text-muted-foreground underline underline-offset-4 outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50">
            Cancel
          </Link>
        </div>
      </section>
    </main>
  );
}

export function RecordReview() {
  return (
    <AccessGate pathname="/open-record" syncUrl={false}>
      <RecordReviewContent />
    </AccessGate>
  );
}
