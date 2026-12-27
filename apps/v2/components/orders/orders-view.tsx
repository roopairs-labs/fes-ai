"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { IconPlus, IconSearch, IconShoppingCartFilled } from "@tabler/icons-react";

import { useQuery } from "convex/react";
import { usePathname } from "next/navigation";
import { api } from "@whirl/backend/convex/_generated/api";
import type { Id } from "@whirl/backend/convex/_generated/dataModel";
import { WorkspaceModulePage } from "@/components/workspace-module-page";
import { useWorkspaceModules } from "@/lib/workspace-modules";
import { AuthModal } from "@/components/auth/auth-modal";
import { StoreSearch } from "@/components/settings/connectors/store-search";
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
import { ManualCheckoutNote } from "./checkout-notice";
import { formOwner, rebindForm } from "./form-owner";
import type { EventExtras } from "./order-actions";
import { OrderDetail } from "./order-detail";
import { OrderFilters } from "./order-filters";
import {
  filterCounts,
  freshRecovery,
  matchesFilter,
  type BusyAction,
  type OrderEvent,
  type OrderFilter,
  type RequestDraft,
  type RequestInput,
} from "./order-model";
import { OrderRow } from "./order-row";
import { OrdersBoundary } from "./orders-boundary";
import { InterruptedRequest } from "./interrupted-request";
import {
  clearKept,
  createKeeper,
  forgetForm,
  keepOnUnmount,
  keeperScope,
  keptForm,
  settleKeeper,
  type FormKeeper,
} from "./kept-form";
import { markReceipt } from "./receipt-journal";
import { RequestForm } from "./request-form";
import {
  afterConfirmation,
  dismissRequest,
  dropTyped,
  failedSend,
  forgetSends,
  keepTyped,
  linkedReview,
  newSession,
  openRequest,
  pickUp,
  retryInterrupted,
  trackSend,
  unfiledRequest,
  type RequestSession,
} from "./request-session";
import { ORDERS_PAGE_SIZE, useProcurement, type PurchaseOrder } from "./use-orders";
import { useRequestPrefill } from "./use-request-prefill";

/* The Orders face: the team's purchase requests, newest first. Anyone in
   the workspace can ask for something; approvers approve, buy it by hand on
   the store's site, then record the order, tracking and delivery. FES AI
   never checks out on its own. */

const EVENT_TOASTS: Record<OrderEvent, string> = {
  approve: "Approved. You're the buyer.",
  decline: "Request declined.",
  cancel: "Request cancelled.",
  record: "Order recorded.",
  ship: "Tracking added.",
  deliver: "Marked delivered.",
};

const ACTION_FALLBACK = "Couldn't update that order. Try again.";
const SENT = "Sent for approval.";
/* For someone who has moved on since, so it stays up longer than most. */
const NOT_SENT = "Your purchase request wasn't sent. New purchase request still has your details.";
const NOT_SENT_MS = 10_000;

type OrderTarget = { workspaceId: Id<"workspaces">; expectedActorUserId: string; id: Id<"purchaseOrders"> };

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

function OrdersPanel({ keeper }: { keeper: FormKeeper }) {
  const { authLoading, isAuthenticated, overview, list, waiting, request, transition, reconcile, correct } =
    useProcurement();
  const [finding, setFinding] = useState(false);
  const [filter, setFilter] = useState<OrderFilter>("all");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [session, setSession] = useState<RequestSession | null>(null);
  /* While a request is sending its dialog can't be dismissed, until the form
     says that it's taking a while. Keyed by request so Start another isn't
     held by the send it left behind. */
  const [sendingKey, setSendingKey] = useState<string | null>(null);
  /* The request whose form is open. A late answer only closes the form that
     sent it, never a newer one. A toast tells it once that form is gone. */
  const openKey = useRef<string | null>(null);
  useEffect(() => {
    openKey.current = session?.requestKey ?? null;
  }, [session]);
  const [busy, setBusy] = useState<Record<string, BusyAction>>({});
  const inFlight = useRef(new Set<string>());
  /* An order opens with focus on its body, not the first link, so Enter
     can't send someone to the store before they've read anything. */
  const detailRef = useRef<HTMLDivElement>(null);
  const [authOpen, setAuthOpen] = useState(false);

  const owner = formOwner(overview);
  /* Which owner this panel sees right now, or null once it unmounts. A send
     that lands later only toasts if that same person is still here. */
  const liveOwner = useRef<string | null>(owner);
  useEffect(() => {
    liveOwner.current = owner;
    return () => {
      liveOwner.current = null;
    };
  }, [owner]);

  const ordersOpen = useRequestPrefill(
    (prefill) => { setSelectedId(null); setSession(openRequest(owner, prefill)); },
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
  const binding = rebindForm(bound, owner, signedOut);
  if (binding.bound !== bound) {
    if (binding.close) {
      setSelectedId(null);
      setSession(null);
      if (bound !== null) forgetSends(bound);
      clearKept(keeper);
    } else if (session !== null) {
      // A form opened before its owner was known (it wasn't on screen yet).
      setSession(pickUp(session, binding.bound));
    } else if (binding.bound !== null) {
      // Orders fell over with this person's form open: it comes back now that
      // a fresh overview names the same person in the same workspace.
      setSession(keptForm(keeper, binding.bound));
    }
    setBound(binding.bound);
  }

  /* The kept form is on screen now, or there wasn't one for this person:
     either way nothing kept may outlive a verified answer. */
  useEffect(() => {
    if (bound !== null) clearKept(keeper);
  }, [keeper, bound]);

  /* Hand the open form to OrdersView as the panel unmounts. A thrown read
     leaves it there for Try again; OrdersView drops it when Orders is left,
     its grant is lost or the account changes. */
  const latestDraft = useRef<{ requestKey: string; draft: RequestDraft } | null>(null);
  const unmounting = useRef({ bound, session });
  useEffect(() => {
    unmounting.current = { bound, session };
  });
  useEffect(() => () => {
    const { bound: keptOwner, session: open } = unmounting.current;
    const edit = latestDraft.current;
    const draft = open && edit?.requestKey === open.requestKey ? edit.draft : null;
    keepOnUnmount(keeper, keptOwner, open, draft);
  }, [keeper]);

  const orders = list.results;
  const firstPageLoading =
    !overview || list.status === "LoadingFirstPage" || waiting.status === "LoadingFirstPage";
  const allLoaded = list.status === "Exhausted";
  const counts = useMemo(
    () => filterCounts(orders, { results: waiting.results, status: waiting.status }),
    [orders, waiting.results, waiting.status],
  );
  /* The list the picked filter reads, and loads more of. */
  const source = filter === "attention" ? waiting : list;
  const visible = source.results.filter((order) => matchesFilter(order.status, filter));
  const listed = orders.find((order) => order._id === selectedId);
  /* Read by id when the order isn't in the main list, and always for an
     approved one: only that fresh read says whether an owner must reconcile
     it. One opened from Needs approval leaves that list once it's decided,
     so this read is already there to take over. */
  const linkedOrder = useQuery(
    api.procurement.orderById,
    ordersOpen && workspaceId && selectedId && (!listed || listed.status === "approved")
      ? { workspaceId, id: selectedId } : "skip",
  );
  const selected = listed ?? waiting.results.find((order) => order._id === selectedId) ?? linkedOrder;
  const recovery = freshRecovery(selected, linkedOrder);
  const showDetail = ordersOpen && selectedId !== null && overview !== undefined;
  const viewer = overview ? { userId: overview.userId, canApprove: overview.canApprove } : null;
  /* Moves each time an order opens or closes, so a save knows whether the
     panel that sent it is still there to show a refusal. */
  const visit = useRef(0);
  useEffect(() => {
    visit.current += 1;
  }, [showDetail, selectedId]);

  const stopSending = (requestKey: string) =>
    setSendingKey((current) => (current === requestKey ? null : current));

  /* New purchase request brings back what was typed, and a send on its way. */
  const dismissForm = () => {
    if (!session) return;
    const sending = owner !== null && unfiledRequest(owner, session.requestKey)?.pending !== undefined;
    setSession((current) => (sending ? null : dismissRequest(current, session.requestKey)));
  };

  const cancelForm = () => {
    if (owner && session) dropTyped(owner, session.requestKey);
    dismissForm();
  };

  /** Closes the form of a request that was just filed. False if it was
   *  closed already. */
  const closeSent = (requestKey: string) => {
    const open = openKey.current === requestKey;
    if (open) openKey.current = null;
    stopSending(requestKey);
    setSession((current) => afterConfirmation(current, requestKey));
    return open;
  };

  const submit = async (input: RequestInput, draft: RequestDraft) => {
    if (!session || !overview || !owner) throw new Error("Orders are still loading. Try again in a moment.");
    const { requestKey } = session;
    setSendingKey(requestKey);
    markReceipt(owner, requestKey, true);
    try {
      const sent = request({ workspaceId: overview.workspaceId, expectedActorUserId: overview.userId, requestKey, ...input });
      trackSend(owner, requestKey, draft, sent);
      await sent;
    } catch (error) {
      /* A refusal means nothing was filed, except for a retry: its first send
         can be the reason. */
      if (!session.retrying) markReceipt(owner, requestKey, false);
      stopSending(requestKey);
      if (liveOwner.current === owner && openKey.current !== requestKey) showToast(NOT_SENT, NOT_SENT_MS);
      throw error;
    }
    forgetForm(keeper, owner, requestKey);
    const wasOpen = closeSent(requestKey);
    if (liveOwner.current !== owner) return;
    markReceipt(owner, requestKey, false);
    if (wasOpen) setFilter("all");
    showToast(wasOpen ? SENT : "Your purchase request was sent for approval.");
  };

  const openNew = () => setSession(openRequest(owner));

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
        expectedStatus: order.status,
        ...extras,
      });
      if (liveOwner.current === owner) showToast(EVENT_TOASTS[event]);
      return true;
    } catch (error) {
      if (liveOwner.current === owner) showToast(orderErrorText(error, ACTION_FALLBACK));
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

  /* Errors come back to the panel, which shows them inline, or land in a
     toast once that panel is closed. True once saved. */
  const settle = async (
    order: PurchaseOrder,
    action: "reconcile" | "correct",
    done: string,
    save: (target: OrderTarget) => Promise<null>,
  ) => {
    if (!overview || inFlight.current.has(order._id) || order.workspaceId !== workspaceId) return false;
    const sentFrom = visit.current;
    inFlight.current.add(order._id);
    setBusy((current) => ({ ...current, [order._id]: action }));
    try {
      await save({ workspaceId: order.workspaceId, expectedActorUserId: overview.userId, id: order._id });
      if (liveOwner.current === owner) showToast(done);
      return true;
    } catch (error) {
      if (visit.current === sentFrom) throw error;
      if (liveOwner.current === owner) showToast(orderErrorText(error, ACTION_FALLBACK));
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
          <div className="flex flex-wrap items-center gap-2">
            {!signedOut && (
              <>
                <Button
                  variant="outline"
                  aria-expanded={finding}
                  onClick={() => setFinding((open) => !open)}
                >
                  <IconSearch data-icon="inline-start" />
                  Find products
                </Button>
                <Button disabled={!overview} onClick={openNew}>
                  <IconPlus data-icon="inline-start" />
                  New purchase request
                </Button>
              </>
            )}
          </div>
        </header>

        <ManualCheckoutNote className="mt-4" />
        {finding && !signedOut && <div className="mt-6"><StoreSearch /></div>}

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
              <Button size="sm" onClick={openNew}>
                <IconPlus data-icon="inline-start" />
                New purchase request
              </Button>
            }
          />
        ) : (
          <section className="mt-6">
            <OrderFilters value={filter} counts={counts} onChange={setFilter} />
            {visible.length === 0 && filter === "attention" && waiting.status !== "Exhausted" ? (
              <Skeleton className="mt-3 h-16 rounded-lg" />
            ) : visible.length === 0 ? (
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
            {source.status !== "Exhausted" && (
              <div className="mt-4 flex justify-center">
                <Button
                  size="sm"
                  variant="outline"
                  disabled={source.status !== "CanLoadMore"}
                  className="min-w-[112px]"
                  onClick={() => source.loadMore(ORDERS_PAGE_SIZE)}
                >
                  {source.status === "LoadingMore" ? <Spinner /> : "Load more"}
                </Button>
              </div>
            )}
            {!allLoaded && (
              <p className="mt-2 text-center text-[12px] text-muted-foreground">
                In progress, Done and All count the {orders.length} newest orders loaded so far.
              </p>
            )}
          </section>
        )}
      </div>

      {/* A prefill that lands before sign-in waits here and opens once the
          team's workspace is known. */}
      <Dialog
        open={ordersOpen && !showDetail && session !== null && overview !== undefined}
        onOpenChange={(open) => !open && !showDetail && sendingKey !== session?.requestKey && dismissForm()}
      >
        <DialogContent className="top-[6vh] max-h-[88dvh] max-w-lg overflow-y-auto">
          <DialogHeader>
            <DialogTitle>
              {session?.interruptedKey ? "Check your last request" : session?.retrying ? "Retry purchase request" : "New purchase request"}
            </DialogTitle>
            <DialogDescription>
              {session?.interruptedKey ? "Nothing is sent by checking." : "Sends this to your team’s approvers. Nothing is bought yet."}
            </DialogDescription>
          </DialogHeader>
          {session?.interruptedKey && overview && owner ? (
            <div className="mt-4">
              <InterruptedRequest
                workspaceId={overview.workspaceId}
                userId={overview.userId}
                requestKey={session.interruptedKey}
                onClose={() => setSession(null)}
                onRetry={() => setSession(retryInterrupted(session, owner))}
                onView={(id) => {
                  markReceipt(owner, session.interruptedKey!, false);
                  setSession(linkedReview(session));
                  setSelectedId(id);
                }}
                onSeparate={() => {
                  markReceipt(owner, session.interruptedKey!, false);
                  setSession({ ...session, interruptedKey: undefined });
                }}
              />
            </div>
          ) : session && (
            <div className="mt-4">
              <RequestForm
                key={session.requestKey}
                initial={session.draft}
                droppedUrl={session.droppedUrl}
                pending={session.pending}
                refused={session.refused}
                onSubmit={submit}
                onCancel={cancelForm}
                onSlow={() => stopSending(session.requestKey)}
                onPendingFailed={(pending) => setSession((current) => failedSend(current, pending))}
                onDraftChange={(draft) => {
                  latestDraft.current = { requestKey: session.requestKey, draft };
                  if (owner) keepTyped(owner, session, draft);
                }}
                onSent={() => {
                  if (owner) {
                    markReceipt(owner, session.requestKey, false);
                    forgetForm(keeper, owner, session.requestKey);
                  }
                  if (closeSent(session.requestKey)) showToast(SENT);
                }}
                onStartAnother={() => setSession(session.another ?? newSession())}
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
                onReconcile={async (resolution) => {
                  const done = resolution.kind === "paid" ? "Order recorded." : "Request closed.";
                  await settle(selected, "reconcile", done, (target) => reconcile({ ...target, resolution }));
                }}
                onCorrect={(changes) =>
                  settle(selected, "correct", "Order corrected.", (target) => correct({ ...target, changes }))
                }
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
  /* Above the error screen, so Try again finds the form the failed panel
     left. Leaving Orders, a denied or unchecked grant, or another account
     empties it; it goes entirely when OrdersView unmounts. */
  const [keeper] = useState(createKeeper);
  const scope = keeperScope(usePathname(), useWorkspaceModules());
  useEffect(() => {
    settleKeeper(keeper, scope);
  }, [keeper, scope]);
  return (
    <WorkspaceModulePage module="orders" blockedContent={<DiscardOrderLink />}>
      <OrdersBoundary>
        <OrdersPanel keeper={keeper} />
      </OrdersBoundary>
    </WorkspaceModulePage>
  );
}
