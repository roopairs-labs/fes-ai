"use client";

import { createContext, useContext, useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { IconCircleCheckFilled, IconX } from "@tabler/icons-react";
import { useMutation, useQuery } from "convex/react";

import { api } from "@whirl/backend/convex/_generated/api";
import { parseProductUrl } from "@whirl/backend/convex/procurement/productUrl";
import { OrdersBoundary } from "@/components/orders/orders-boundary";
import {
  EMPTY_DRAFT,
  ORDER_LIMITS,
  type RequestDraft,
  type RequestInput,
} from "@/components/orders/order-model";
import { RequestForm } from "@/components/orders/request-form";
import { Button, buttonVariants } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { useIncognitoState } from "@/lib/incognito";
import { useIsThreadOpen } from "@/lib/locked/keyring";
import { useKnownLocked } from "@/lib/locked/locked-ids";
import { useWorkspaceModules } from "@/lib/workspace-modules";
import { threadIdFromPath } from "@/lib/team-access";
import { dismissReceipt, reviewScope, sendOnce, submissionFor, subscribeToReviews } from "./review-submission";

/* Review a purchase request right in the chat. The trigger only opens the
   Orders request form, prefilled; a person edits it and presses Send for
   approval. Nothing is written before that press, and nothing is ever
   bought here: an approver checks out on the store's site by hand.

   One message and product share a request key across reloads. The
   form binds to the workspace and member the overview names when it opens,
   and closes itself if the route, the user or the workspace changes. */

type ThreadContext = { incognito: boolean; threadId: string | null; locked: boolean };

function isSavedPrivateThread({ incognito, threadId, locked }: ThreadContext): boolean {
  return incognito === false && typeof threadId === "string" && threadId.length > 0 && locked === false;
}

/** Store browsing needs a signed-in, saved thread, not an Orders grant. */
export function purchaseRequestsAllowed(context: ThreadContext & { isAuthenticated: boolean }): boolean {
  return context.isAuthenticated === true && isSavedPrivateThread(context);
}

export function usePurchaseRequestsAllowed(): boolean {
  const modules = useWorkspaceModules();
  const incognito = useIncognitoState();
  const threadId = threadIdFromPath(usePathname() ?? "");
  const knownLocked = useKnownLocked(threadId);
  const lockOpen = useIsThreadOpen(threadId);
  return modules.kind === "ready" && modules.orders && isSavedPrivateThread({
    incognito: incognito.enabled, threadId, locked: knownLocked || lockOpen,
  });
}

/** The request form's starting point. A link the store rulebook refuses
 *  starts empty and says why; a quantity out of range starts at 1. */
export function reviewDraft(item: { url: string; title?: string; qty: number }): {
  draft: RequestDraft;
  droppedUrl: boolean;
} {
  const parsed = parseProductUrl(item.url.trim());
  const qty =
    Number.isInteger(item.qty) &&
    item.qty >= ORDER_LIMITS.minQuantity &&
    item.qty <= ORDER_LIMITS.maxQuantity
      ? item.qty
      : 1;
  return {
    draft: {
      ...EMPTY_DRAFT,
      url: parsed?.url ?? "",
      title: (item.title ?? parsed?.title ?? "").slice(0, ORDER_LIMITS.title),
      quantity: String(qty),
    },
    droppedUrl: parsed === null,
  };
}

/** Where a sent request lives in Orders. */
export function orderHref(orderId: string): string {
  return `/orders#order=${encodeURIComponent(orderId)}`;
}

/** A button around `children` that opens the in-chat review. Gated like the
 *  prompt links: nothing renders in a shared, incognito or locked view. */
export function ReviewPurchase({
  url,
  title,
  qty,
  children,
}: {
  url: string;
  title?: string;
  qty: number;
  children: ReactNode;
}) {
  if (!usePurchaseRequestsAllowed()) return null;
  return (
    <PurchaseReview item={{ url, title, qty }} label={title ? `Review purchase request: ${title}` : "Review purchase request"}>
      {children}
    </PurchaseReview>
  );
}

/** The trigger and its panel, no gate. The live form mounts only once
 *  opened, so a closed trigger asks nothing of the server. */
export function PurchaseReview({
  item,
  label,
  className = "",
  alignEnd = false,
  children,
}: {
  item: { url: string; title?: string; qty: number };
  label: string;
  className?: string;
  /** Hug the right edge, as under a user's own prompt. */
  alignEnd?: boolean;
  children: ReactNode | ((open: boolean) => ReactNode);
}) {
  const [open, setOpen] = useState(false);
  return (
    <div className={`flex w-full min-w-0 flex-col gap-2 ${alignEnd ? "items-end" : "items-start"}`}>
      <button
        type="button"
        aria-expanded={open}
        aria-label={label}
        onClick={() => setOpen((value) => !value)}
        className={`max-w-full min-w-0 rounded-2xl text-left outline-offset-2 focus-visible:outline-2 focus-visible:outline-ring ${className}`}
      >
        {typeof children === "function" ? children(open) : children}
      </button>
      {open && <ReviewPanel item={item} onClose={() => setOpen(false)} />}
    </div>
  );
}

export function ReviewPanel({
  item,
  onClose,
}: {
  item: { url: string; title?: string; qty: number };
  onClose: () => void;
}) {
  return (
    <section
      aria-label="Review purchase request"
      className="w-full max-w-lg min-w-0 rounded-2xl bg-background p-4 text-left ring-1 ring-border"
    >
      <header className="mb-4 flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="text-sm font-semibold">Review purchase request</h3>
          <p className="mt-0.5 text-[12.5px]/5 text-muted-foreground">
            Edit anything, then send it to your team&apos;s approvers. Nothing is bought yet.
          </p>
        </div>
        <Button type="button" variant="ghost" size="icon-sm" aria-label="Close review" onClick={onClose}>
          <IconX />
        </Button>
      </header>
      <OrdersBoundary>
        <LiveReview item={item} onClose={onClose} />
      </OrdersBoundary>
    </section>
  );
}

// Both the link CTA and the comparison card descend from the same user turn.
export const PurchaseTurn = createContext<string | null>(null);

export type Member = { workspaceId: string; userId: string };

function sameMember(a: Member, b: Member): boolean {
  return a.workspaceId === b.workspaceId && a.userId === b.userId;
}

/** An open form belongs to the route it opened on and the member bound at
 *  open. Leaving the route, or a different user or workspace, ends it. */
export function reviewIsStale(state: {
  openedPath: string | null;
  path: string | null;
  bound: Member | null;
  member: Member | null;
}): boolean {
  if (state.path !== state.openedPath) return true;
  return state.bound !== null && state.member !== null && !sameMember(state.bound, state.member);
}

function LiveReview({
  item,
  onClose,
}: {
  item: { url: string; title?: string; qty: number };
  onClose: () => void;
}) {
  const overview = useQuery(api.procurement.overview, {});
  const request = useMutation(api.procurement.request);
  const pathname = usePathname();
  const [opened] = useState(() => ({ pathname, ...reviewDraft(item) }));
  const [bound, setBound] = useState<Member | null>(null);
  const [sentId, setSentId] = useState<string | null>(null);
  const turn = useContext(PurchaseTurn);
  const scope = bound && turn ? reviewScope(bound, opened.pathname, opened.draft.url || item.url, turn) : "";
  const submission = useSyncExternalStore(subscribeToReviews, () => submissionFor(scope), () => undefined);
  const [sending, setSending] = useState(false);

  const member: Member | null = overview ? { workspaceId: overview.workspaceId, userId: overview.userId } : null;
  if (member && !bound) setBound(member);
  const stale = reviewIsStale({ openedPath: opened.pathname, path: pathname, bound, member });

  useEffect(() => {
    if (stale) onClose();
  }, [stale, onClose]);

  if (stale || !turn) return null;
  if (!overview || !bound) {
    return (
      <div className="flex justify-center py-6 text-muted-foreground">
        <Spinner />
      </div>
    );
  }

  const receipt = sentId ?? submission?.id;
  if (receipt) return <SentReceipt orderId={receipt} onDone={() => { dismissReceipt(scope); onClose(); }} />;
  if (submission && !sending) return <p role="status">Sending your request for approval…</p>;

  const submit = async (input: RequestInput) => {
    if (!sameMember(bound, { workspaceId: overview.workspaceId, userId: overview.userId })) {
      throw new Error("Your workspace changed. Close this and start again.");
    }
    setSending(true);
    try {
      const id = await sendOnce(scope, (requestKey) =>
        request({ workspaceId: overview.workspaceId, expectedActorUserId: overview.userId, requestKey, ...input }),
      );
      setSentId(id);
    } finally {
      setSending(false);
    }
  };

  return (
    <RequestForm
      key={scope}
      initial={opened.draft}
      droppedUrl={opened.droppedUrl}
      onSubmit={submit}
      onCancel={onClose}
    />
  );
}

/** What's left after Send: the server's own id, and the way to it. */
export function SentReceipt({ orderId, onDone }: { orderId: string; onDone: () => void }) {
  return (
    <div role="status" className="flex flex-col gap-3">
      <p className="flex items-start gap-2 text-[13px]/5">
        <IconCircleCheckFilled size={16} className="mt-0.5 shrink-0 text-fes-green-text dark:text-emerald-300" />
        <span>Sent for approval. Check Orders for the current status or start a new request there.</span>
      </p>
      <div className="flex items-center justify-end gap-2">
        <Button type="button" variant="ghost" size="sm" onClick={onDone}>
          Done
        </Button>
        <Link href={orderHref(orderId)} prefetch={false} className={buttonVariants({ size: "sm" })}>
          View in Orders
        </Link>
      </div>
    </div>
  );
}
