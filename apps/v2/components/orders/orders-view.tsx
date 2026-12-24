"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { IconPlus, IconSearch, IconShoppingCartFilled } from "@tabler/icons-react";

import { useQuery } from "convex/react";
import { api } from "@whirl/backend/convex/_generated/api";
import type { Id } from "@whirl/backend/convex/_generated/dataModel";
import { WorkspaceModulePage } from "@/components/workspace-module-page";
import { AuthModal } from "@/components/auth/auth-modal";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { orderErrorText } from "./order-errors";
import { showToast } from "@/lib/toasts";
import { useView } from "@/lib/view";
import { ManualCheckoutNote } from "./checkout-notice";
import { formOwner, rebindForm } from "./form-owner";
import type { EventExtras } from "./order-actions";
import { OrderDetail } from "./order-detail";
import { OrderFilters } from "./order-filters";
import {
  EMPTY_DRAFT,
  freshRecovery,
  matchesFilter,
  newRequestKey,
  ORDER_FILTERS,
  type BusyAction,
  type OrderEvent,
  type OrderFilter,
  type RequestDraft,
  type ReconcileResolution,
  type RequestInput,
} from "./order-model";
import { OrderRow } from "./order-row";
import { OrdersBoundary } from "./orders-boundary";
import { RequestForm } from "./request-form";
import { ORDERS_PAGE_SIZE, useProcurement, type PurchaseOrder } from "./use-orders";
import { useRequestPrefill, type Prefill } from "./use-request-prefill";

/* The Orders face: the team's purchase requests, newest first. Anyone in
   the workspace can ask for something; approvers approve, buy it by hand on
   the store's site, then record the order, tracking and delivery. FES AI
   never checks out on its own. */

type RequestSession = {
  draft: RequestDraft;
  droppedUrl: boolean;
  /** One per form session, so a retry can't file the request twice. */
  requestKey: string;
};

const EVENT_TOASTS: Record<OrderEvent, string> = {
  approve: "Approved. You're the buyer.",
  decline: "Request declined.",
  cancel: "Request cancelled.",
  record: "Order recorded.",
  ship: "Tracking added.",
  deliver: "Marked delivered.",
};

const ACTION_FALLBACK = "Couldn't update that order. Try again.";

function newSession(prefill?: Prefill): RequestSession {
  return {
    draft: prefill
      ? {
          ...EMPTY_DRAFT,
          url: prefill.url,
          title: prefill.title,
          quantity: prefill.quantity || EMPTY_DRAFT.quantity,
        }
      : EMPTY_DRAFT,
    droppedUrl: prefill?.rejectedUrl ?? false,
    requestKey: newRequestKey(),
  };
}

function useMinuteClock(active: boolean) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    /* Catch up right after coming back on screen, then tick each minute. */
    const tick = () => setNow(Date.now());
    const first = setTimeout(tick, 0);
    const id = setInterval(tick, 60_000);
    return () => {
      clearTimeout(first);
      clearInterval(id);
    };
  }, [active]);
  return now;
}

function OrdersPanel() {
  const { authLoading, isAuthenticated, overview, list, request, transition, reconcile } = useProcurement();
  const { openSettings } = useView();
  const [filter, setFilter] = useState<OrderFilter>("all");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [session, setSession] = useState<RequestSession | null>(null);
  /* While a request is sending its dialog can't be dismissed, and a late
     answer only closes the session that sent it, never a newer one. */
  const [submitting, setSubmitting] = useState(false);
  const [busy, setBusy] = useState<Record<string, BusyAction>>({});
  const inFlight = useRef(new Set<string>());
  /* An order opens with focus on its body, not the first link, so Enter
     can't send someone to the store before they've read anything. */
  const detailRef = useRef<HTMLDivElement>(null);
  const [authOpen, setAuthOpen] = useState(false);

  const ordersOpen = useRequestPrefill(
    (prefill) => { setSelectedId(null); setSession(newSession(prefill)); },
    (id) => { setSession(null); setSelectedId(id); },
  );
  const now = useMinuteClock(ordersOpen);

  /* The shell keeps this face mounted, and the dialogs portal out of it.
     Leaving /orders (Back included) closes them in the same render, so a
     purchase dialog can never float over the chat. */
  const [wasOpen, setWasOpen] = useState(ordersOpen);
  if (ordersOpen !== wasOpen) {
    setWasOpen(ordersOpen);
    if (!ordersOpen) {
      setSelectedId(null);
      setSession(null);
    }
  }

  /* Signing out, or another person or workspace showing up, closes whatever
     was open, in the same render, so an unsent request never follows its
     author to the next person on a shared tablet or to the wrong team. */
  const workspaceId = overview?.workspaceId ?? null;
  const signedOut = !authLoading && !isAuthenticated;
  const [bound, setBound] = useState<string | null>(null);
  const binding = rebindForm(bound, formOwner(overview), signedOut);
  if (binding.bound !== bound) {
    if (binding.close) {
      setSelectedId(null);
      setSession(null);
    }
    setBound(binding.bound);
  }

  const orders = list.results;
  const firstPageLoading = !overview || list.status === "LoadingFirstPage";
  const allLoaded = list.status === "Exhausted";
  const counts = useMemo(() => {
    const result = {} as Record<OrderFilter, number>;
    for (const { value } of ORDER_FILTERS) {
      result[value] = orders.filter((order) => matchesFilter(order.status, value)).length;
    }
    return result;
  }, [orders]);
  const visible = orders.filter((order) => matchesFilter(order.status, filter));
  const localOrder = orders.find((order) => order._id === selectedId);
  /* Read by id when the order isn't loaded, and always for an approved one:
     only that fresh read says whether an owner must reconcile it. */
  const linkedOrder = useQuery(
    api.procurement.orderById,
    ordersOpen && workspaceId && selectedId && (!localOrder || localOrder.status === "approved")
      ? { workspaceId, id: selectedId } : "skip",
  );
  const selected = localOrder ?? linkedOrder;
  const recovery = freshRecovery(selected, linkedOrder);
  const showDetail = ordersOpen && selectedId !== null && overview !== undefined;
  const viewer = overview ? { userId: overview.userId, canApprove: overview.canApprove } : null;

  const submit = async (input: RequestInput) => {
    if (!session || !overview) throw new Error("Orders are still loading. Try again in a moment.");
    const { requestKey } = session;
    setSubmitting(true);
    try {
      await request({ workspaceId: overview.workspaceId, expectedActorUserId: overview.userId, requestKey, ...input });
    } finally {
      setSubmitting(false);
    }
    setSession((current) => (current?.requestKey === requestKey ? null : current));
    setFilter("all");
    showToast("Sent for approval.");
  };

  const send = async (order: PurchaseOrder, event: OrderEvent, extras?: EventExtras) => {
    if (!overview || inFlight.current.has(order._id) || order.workspaceId !== workspaceId) return false;
    inFlight.current.add(order._id);
    setBusy((current) => ({ ...current, [order._id]: event }));
    try {
      await transition({
        workspaceId: order.workspaceId,
        expectedActorUserId: overview.userId,
        id: order._id as Id<"purchaseOrders">,
        event,
        ...extras,
      });
      showToast(EVENT_TOASTS[event]);
      return true;
    } catch (error) {
      showToast(orderErrorText(error, ACTION_FALLBACK));
      return false;
    } finally {
      inFlight.current.delete(order._id);
      setBusy((current) => {
        const next = { ...current };
        delete next[order._id];
        return next;
      });
    }
  };

  /* Errors come back to the panel, which shows them inline. */
  const settle = async (order: PurchaseOrder, resolution: ReconcileResolution) => {
    if (!overview || inFlight.current.has(order._id) || order.workspaceId !== workspaceId) return;
    inFlight.current.add(order._id);
    setBusy((current) => ({ ...current, [order._id]: "reconcile" }));
    try {
      await reconcile({
        workspaceId: order.workspaceId,
        expectedActorUserId: overview.userId,
        id: order._id as Id<"purchaseOrders">,
        resolution,
      });
      showToast(resolution.kind === "paid" ? "Paid order recorded." : "Request closed.");
    } finally {
      inFlight.current.delete(order._id);
      setBusy((current) => {
        const next = { ...current };
        delete next[order._id];
        return next;
      });
    }
  };

  return (
    <div className="flex min-h-0 flex-1 overflow-y-auto px-4 [scrollbar-gutter:stable_both-edges] md:px-6">
      <div className="mx-auto h-fit w-full max-w-3xl pt-[max(1rem,env(safe-area-inset-top))] pb-10 md:pt-10 md:pb-16">
        <header className="flex flex-wrap items-center justify-between gap-x-6 gap-y-4">
          <div className="min-w-0">
            <h1 className="text-xl font-semibold tracking-tight">Orders</h1>
            <p className="mt-1 text-sm text-muted-foreground">
              Purchase requests for your team. An approver reviews each one, then buys it on the
              store&apos;s site by hand.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <Button variant="outline" onClick={() => openSettings("connectors")}>
              <IconSearch data-icon="inline-start" />
              Find products
            </Button>
            {!signedOut && (
              <Button disabled={!overview} onClick={() => setSession(newSession())}>
                <IconPlus data-icon="inline-start" />
                New request
              </Button>
            )}
          </div>
        </header>

        <ManualCheckoutNote className="mt-4" />

        {signedOut ? (
          <EmptyState
            title="Sign in to see your team's orders"
            body="Purchasing is invite-only. Sign in with the account your team invited."
            action={<Button size="sm" onClick={() => setAuthOpen(true)}>Sign in</Button>}
          />
        ) : firstPageLoading ? (
          <div className="mt-6 flex flex-col gap-2">
            <Skeleton className="h-8 w-72 rounded-full" />
            {Array.from({ length: 4 }, (_, index) => (
              <Skeleton key={index} className="h-16 rounded-lg" />
            ))}
          </div>
        ) : orders.length === 0 && allLoaded ? (
          <EmptyState
            title="No orders yet"
            body="Paste a product link to ask for something. Nothing is bought until an approver says yes and checks out on the store's site."
            action={
              <Button size="sm" onClick={() => setSession(newSession())}>
                <IconPlus data-icon="inline-start" />
                New request
              </Button>
            }
          />
        ) : (
          <section className="mt-6">
            <OrderFilters value={filter} counts={counts} onChange={setFilter} />
            {visible.length === 0 ? (
              <p className="mt-3 rounded-xl border border-dashed border-border px-4 py-6 text-center text-[13px] text-muted-foreground">
                Nothing here right now.
              </p>
            ) : (
              <ul className="mt-2 -mx-3 flex flex-col">
                {visible.map((order) => (
                  <OrderRow key={order._id} order={order} now={now} onOpen={() => setSelectedId(order._id)} />
                ))}
              </ul>
            )}
            {!allLoaded && (
              <div className="mt-4 flex flex-col items-center gap-2">
                <Button
                  size="sm"
                  variant="outline"
                  disabled={list.status !== "CanLoadMore"}
                  className="min-w-[112px]"
                  onClick={() => list.loadMore(ORDERS_PAGE_SIZE)}
                >
                  {list.status === "LoadingMore" ? <Spinner /> : "Load more"}
                </Button>
                <p className="text-center text-[12px] text-muted-foreground">
                  Counts cover the {orders.length} newest orders loaded so far.
                </p>
              </div>
            )}
          </section>
        )}
      </div>

      {/* A prefill that lands before sign-in waits here and opens once the
          team's workspace is known. */}
      <Dialog open={ordersOpen && session !== null && overview !== undefined} onOpenChange={(open) => !open && !submitting && setSession(null)}>
        <DialogContent className="top-[6vh] max-h-[88dvh] max-w-lg overflow-y-auto">
          <DialogHeader>
            <DialogTitle>New purchase request</DialogTitle>
            <DialogDescription>
              Sends this to your team&apos;s approvers. Nothing is bought yet.
            </DialogDescription>
          </DialogHeader>
          {session && (
            <div className="mt-4">
              <RequestForm
                key={session.requestKey}
                initial={session.draft}
                droppedUrl={session.droppedUrl}
                onSubmit={submit}
                onCancel={() => setSession(null)}
              />
            </div>
          )}
        </DialogContent>
      </Dialog>

      <Dialog open={showDetail} onOpenChange={(open) => !open && setSelectedId(null)}>
        <DialogContent className="top-[6vh] max-h-[88dvh] max-w-lg overflow-y-auto" initialFocus={detailRef}>
          <div ref={detailRef} tabIndex={-1} className="outline-none">
            <DialogTitle className="sr-only">{selected?.title ?? "Order"}</DialogTitle>
            {selected === undefined && <Spinner />}
            {selected === null && (
              <DialogDescription>This order is not available in your workspace.</DialogDescription>
            )}
            {selected && viewer && (
              <OrderDetail
                key={selected._id}
                order={selected}
                viewer={viewer}
                busy={busy[selected._id] ?? null}
                onEvent={(event, extras) => send(selected, event, extras)}
                recovery={recovery}
                onReconcile={(resolution) => settle(selected, resolution)}
              />
            )}
          </div>
        </DialogContent>
      </Dialog>

      <AuthModal open={authOpen} onOpenChange={setAuthOpen} />
    </div>
  );
}

function EmptyState({
  title,
  body,
  action,
}: {
  title: string;
  body: string;
  action?: React.ReactNode;
}) {
  return (
    <div className="mt-8 flex flex-col items-center gap-3 rounded-xl border border-dashed border-border px-6 py-10 text-center">
      <span className="flex size-10 items-center justify-center rounded-full bg-muted text-muted-foreground">
        <IconShoppingCartFilled size={18} />
      </span>
      <div className="max-w-sm">
        <h2 className="text-[14px] font-semibold tracking-tight">{title}</h2>
        <p className="mt-1 text-[13px]/5 text-muted-foreground">{body}</p>
      </div>
      {action}
    </div>
  );
}

// Consume blocked links without opening anything. A later grant must not
// resurrect a prefill or order link that arrived under the old access.
function DiscardOrderLink() {
  useRequestPrefill(() => {}, () => {});
  return null;
}

export function OrdersView() {
  return (
    <WorkspaceModulePage module="orders" blockedContent={<DiscardOrderLink />}>
      <OrdersBoundary>
        <OrdersPanel />
      </OrdersBoundary>
    </WorkspaceModulePage>
  );
}
