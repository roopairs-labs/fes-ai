"use client";

import {
  createContext,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { IconCircleCheckFilled, IconX } from "@tabler/icons-react";
import { useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";

import { api } from "@whirl/backend/convex/_generated/api";
import { parseProductUrl } from "@whirl/backend/convex/procurement/productUrl";
import { OrdersBoundary } from "@/components/orders/orders-boundary";
import {
  EMPTY_DRAFT,
  isClosed,
  ORDER_LIMITS,
  type OrderStatus,
  type RequestDraft,
  type RequestInput,
} from "@/components/orders/order-model";
import { RequestForm } from "@/components/orders/request-form";
import { StepDot } from "@/components/orders/status-pill";
import { Button, buttonVariants } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { useIncognitoState } from "@/lib/incognito";
import { useIsThreadOpen } from "@/lib/locked/keyring";
import { useKnownLocked } from "@/lib/locked/locked-ids";
import { useWorkspaceModules } from "@/lib/workspace-modules";
import { threadIdFromPath } from "@/lib/team-access";
import {
  dismissReceipt,
  requestKeyFor,
  reviewScope,
  sendOnce,
  submissionFor,
  subscribeToReviews,
} from "./review-submission";

/* Review a purchase request right in the chat. The trigger only opens the
   Orders request form, prefilled; a person edits it and presses Send for
   approval. Nothing is written before that press, and nothing is ever
   bought here: an approver checks out on the store's site by hand.

   One message and product share a request key across reloads, so a request
   already made from here shows up instead of the form, with what became of
   it. The form binds to the workspace and member the overview names when it
   opens, and closes itself if the route, the user or the workspace changes. */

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

/** What this message already asked for, as the server has it now. */
export type Asked = NonNullable<FunctionReturnType<typeof api.procurement.chatReceipt>>;

/** The form for asking again, filled in like last time. */
export function draftFrom({ url, title, quantity, maxCents, shipTo, po }: Asked): RequestDraft {
  return { url, title, quantity: String(quantity), maxPrice: (maxCents / 100).toFixed(2), shipTo, po: po ?? "" };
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
  const [typed, setTyped] = useState<Typed | null>(null);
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
      {open && <ReviewPanel item={item} typed={typed} onType={setTyped} onClose={() => setOpen(false)} />}
    </div>
  );
}

/** What was typed and not sent, and who typed it for what (reviewScope). Closing
 *  the panel keeps it. Cancel doesn't, and nobody else's form gets it. */
type Typed = { scope: string; draft: RequestDraft };

type ReviewProps = {
  item: { url: string; title?: string; qty: number };
  typed: Typed | null;
  onType: (typed: Typed | null) => void;
  onClose: () => void;
};

function ReviewPanel(props: ReviewProps) {
  return (
    <section
      aria-label="Review purchase request"
      className="w-full max-w-lg min-w-0 rounded-2xl bg-background p-4 text-left ring-1 ring-border"
    >
      <header className="mb-3 flex items-center justify-between gap-3">
        <h3 className="min-w-0 text-sm font-semibold">Review purchase request</h3>
        <Button type="button" variant="ghost" size="icon-sm" aria-label="Close review" onClick={props.onClose}>
          <IconX />
        </Button>
      </header>
      <OrdersBoundary>
        <LiveReview {...props} />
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

/** The key this message and product ask under, once it's worked out. */
function useRequestKey(scope: string): string | null {
  const [made, setMade] = useState<{ scope: string; key: string } | null>(null);
  useEffect(() => {
    if (!scope) return;
    let live = true;
    requestKeyFor(scope).then(
      (key) => live && setMade({ scope, key }),
      /* Thrown into the render, where OrdersBoundary can show it. */
      (error: unknown) => live && setMade(() => { throw error; }),
    );
    return () => {
      live = false;
    };
  }, [scope]);
  return made?.scope === scope ? made.key : null;
}

function LiveReview({ item, typed, onType, onClose }: ReviewProps) {
  const overview = useQuery(api.procurement.overview, {});
  const request = useMutation(api.procurement.request);
  const pathname = usePathname();
  const [opened] = useState(() => ({ pathname, ...reviewDraft(item) }));
  const [bound, setBound] = useState<Member | null>(null);
  const turn = useContext(PurchaseTurn);
  const scope = bound && turn ? reviewScope(bound, opened.pathname, opened.draft.url || item.url, turn) : "";
  const submission = useSyncExternalStore(subscribeToReviews, () => submissionFor(scope), () => undefined);
  /** Set while the form is up, with the closed request it asks for again. What
   *  another tab sends meanwhile never swaps it out from under someone typing. */
  const [form, setForm] = useState<{ again?: Asked } | null>(null);
  const formRef = useRef<HTMLDivElement>(null);
  const formId = useId();

  const member: Member | null = overview ? { workspaceId: overview.workspaceId, userId: overview.userId } : null;
  if (member && !bound) setBound(member);
  const stale = reviewIsStale({ openedPath: opened.pathname, path: pathname, bound, member });
  const requestKey = useRequestKey(scope);
  const asked = useQuery(
    api.procurement.chatReceipt,
    overview && requestKey && !stale
      ? { workspaceId: overview.workspaceId, expectedActorUserId: overview.userId, requestKey }
      : "skip",
  );

  /* On a slow connection the answer from before a send can still be here once
     the send is done. That one still offers the key the send has used. */
  const latest = asked && asked.askAgainKey !== submission?.againKey ? asked : null;
  if (asked === null && !form && !submission) setForm({});

  useEffect(() => {
    if (stale) onClose();
  }, [stale, onClose]);
  /* Ask again goes away with the receipt, so the keyboard carries on here. */
  const again = form?.again;
  useEffect(() => {
    if (again) formRef.current?.focus();
  }, [again]);

  if (stale || !turn) return null;
  if (!form && !latest && submission) return <p role="status">Sending your request for approval…</p>;
  if (!overview || !bound || (!form && !latest)) {
    return (
      <div className="flex justify-center py-6 text-muted-foreground">
        <Spinner />
      </div>
    );
  }
  if (!form && latest) {
    const done = () => {
      dismissReceipt(scope);
      onClose();
    };
    if (latest.status === "requested" && latest.id === submission?.id)
      return (
        <SentReceipt orderId={latest.id} onDone={done}>
          <AskedFor quantity={latest.quantity} title={latest.title} />
        </SentReceipt>
      );
    return (
      <AskedBefore
        asked={latest}
        onAgain={() => {
          dismissReceipt(scope);
          setForm({ again: latest });
        }}
        onDone={done}
      />
    );
  }

  const submit = async (input: RequestInput) => {
    if (!sameMember(bound, { workspaceId: overview.workspaceId, userId: overview.userId })) {
      throw new Error("Your workspace changed. Close this and start again.");
    }
    await sendOnce(
      scope,
      (requestKey) =>
        request({ workspaceId: overview.workspaceId, expectedActorUserId: overview.userId, requestKey, ...input }),
      { form: formId, againKey: again?.askAgainKey },
    );
    onType(null);
    setForm(null);
  };
  const kept = typed?.scope === scope ? typed.draft : null;

  return (
    <div ref={formRef} tabIndex={-1} className="flex flex-col gap-4 outline-none">
      <p className="text-[12.5px]/5 text-muted-foreground">
        Edit anything, then send it to your team&apos;s approvers. Nothing is bought yet.
      </p>
      <RequestForm
        key={again?.id ?? scope}
        initial={kept ?? (again ? draftFrom(again) : opened.draft)}
        droppedUrl={!kept && !again && opened.droppedUrl}
        onSubmit={submit}
        onCancel={() => {
          onType(null);
          onClose();
        }}
        onDraftChange={(draft) => onType({ scope, draft })}
      />
    </div>
  );
}

const ASKED_BEFORE: Record<OrderStatus, string> = {
  requested: "You already asked for this. It's waiting for approval.",
  approved: "You already asked for this. It's approved and waiting to be bought.",
  declined: "You already asked for this, and it was declined.",
  cancelled: "You already asked for this, and it was cancelled.",
  ordered: "You already asked for this, and it's been ordered.",
  shipped: "You already asked for this, and it's on its way.",
  delivered: "You already asked for this, and it was delivered.",
  lost: "You already asked for this, and it got lost on the way.",
  refunded: "You already asked for this, and the store refunded it.",
};

/** Orders says the same about an approved order whose buyer left the team. */
const NOBODY_BUYING =
  "You already asked for this. It was approved, but nobody is buying it anymore. An owner needs to check it.";

/** What the request was really for. The form can change that before it's sent,
 *  and the message above it can be edited after. */
function AskedFor({ quantity, title }: Pick<Asked, "quantity" | "title">) {
  return (
    <span className="mt-0.5 block break-words text-muted-foreground">
      {quantity} × {title}
    </span>
  );
}

/** What became of the request this message already made. Only a closed one can
 *  be asked for again here, so nobody buys the same thing twice by accident. */
export function AskedBefore({
  asked: { id, status, buyerGone, quantity, title },
  onAgain,
  onDone,
}: {
  asked: Pick<Asked, "id" | "status" | "buyerGone" | "quantity" | "title">;
  onAgain: () => void;
  onDone: () => void;
}) {
  const closed = isClosed(status);
  return (
    <div role="status" className="flex flex-col gap-3">
      <p className="flex items-start gap-2 text-[13px]/5">
        <StepDot status={status} />
        <span className="min-w-0 pt-0.5">
          {buyerGone ? NOBODY_BUYING : ASKED_BEFORE[status]}
          <AskedFor quantity={quantity} title={title} />
        </span>
      </p>
      <div className="flex items-center justify-end gap-2">
        {!closed && (
          <Button type="button" variant="ghost" size="sm" onClick={onDone}>
            Done
          </Button>
        )}
        <Link
          href={orderHref(id)}
          prefetch={false}
          className={buttonVariants({ size: "sm", variant: closed ? "ghost" : "default" })}
        >
          View in Orders
        </Link>
        {closed && (
          <Button type="button" size="sm" onClick={onAgain}>
            Ask again
          </Button>
        )}
      </div>
    </div>
  );
}

/** What's left after Send: the server's own id, and the way to it. */
export function SentReceipt({ orderId, onDone, children }: { orderId: string; onDone: () => void; children?: ReactNode }) {
  return (
    <div role="status" className="flex flex-col gap-3">
      <p className="flex items-start gap-2 text-[13px]/5">
        <IconCircleCheckFilled size={16} className="mt-0.5 shrink-0 text-fes-green-text dark:text-emerald-300" />
        <span className="min-w-0">
          Sent for approval. Check Orders for the current status or start a new request there.
          {children}
        </span>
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
