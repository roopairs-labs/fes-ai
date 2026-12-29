"use client";

import { useEffect, useRef, useState, type ComponentType } from "react";
import { usePathname } from "next/navigation";
import { IconLoader2 } from "@tabler/icons-react";
import { useConvexAuth } from "convex/react";
import { AnimatePresence, motion } from "motion/react";

import { billingLoadingMessage } from "@/lib/billing-loading";
import { useIncognitoState } from "@/lib/incognito";
import { syncLockedIds } from "@/lib/locked/locked-ids";
import { threadDisplayTitle } from "@/lib/locked/locked-title";
import { clearThreadMessageCache } from "@/lib/message-cache";
import { useNavModules } from "@/lib/module-preferences-data";
import { paneFlip } from "@/lib/motion";
import { onDemand, useOnDemand } from "@/lib/on-demand";
import { SECTION_TITLES } from "@/lib/settings-sections";
import { useThreadPaging, useThreadSummary, useThreads } from "@/lib/threads";
import { useDeviceContextReport } from "@/lib/use-device-context";
import { useView } from "@/lib/view";
import { ChatView } from "./chat-view";
import { SectionErrorBoundary } from "./errors/section-error-boundary";
import { HistoryView } from "./mobile/history-view";
import { MobileTabBar } from "./mobile/tab-bar";
import { IncognitoJanitor } from "./incognito-toggle";
import { PageSlide } from "./page-slide";
import { Sidebar } from "./sidebar";
import { LockDialogs } from "./locked/lock-dialogs";
import { Toaster } from "./toaster";
import { ShellGate } from "./shell-gate";
import { messageRows, WarmMessages } from "./thread/thread-view";
import {
  DeploymentWatcher,
  ResetNoticeDialog,
  UsageMultiplierBanner,
} from "./system-status";

/* The second face is nine settings sections and the whole integrations
   store, and it used to be imported — and mounted, and subscribed — on
   every page load, including the chat home nobody opens settings from.
   Split out, it costs nothing until it is wanted.

   Warmed on idle rather than left to load on click: the slide between faces
   is the app's most-repeated animation, and it should never wait on a
   network round trip. By the time anyone reaches for settings the code is
   in, so the face is there on the first frame — the same as when it was
   static, minus the cost to first paint. Someone quicker than that waits for
   the code and no longer: next/dynamic would keep its spinner up for 300 ms
   (lib/on-demand.ts). */
function awayView(importer: () => Promise<{ View: ComponentType }>) {
  const code = onDemand(importer);
  function AwayView() {
    const loaded = useOnDemand(code);
    return loaded ? <loaded.View /> : <AwayFaceLoading />;
  }
  return Object.assign(AwayView, { warm: code.warm });
}

const SettingsView = awayView(() =>
  import("./settings/settings-view").then((module) => ({ View: module.SettingsView })),
);
const IntegrationsView = awayView(() =>
  import("./integrations/integrations-view").then((module) => ({ View: module.IntegrationsView })),
);
const OrdersView = awayView(() =>
  import("./orders/orders-view").then((module) => ({ View: module.OrdersView })),
);
const AgentsView = awayView(() =>
  import("./agents/agents-view").then((module) => ({ View: module.AgentsView })),
);
const RequestsView = awayView(() =>
  import("./requests/requests-view").then((module) => ({ View: module.RequestsView })),
);

/* Only ever seen by someone who opened a settings URL cold, before the warm
   below has had a chance to run — every in-app trip finds the chunk already
   there. Same spinner the thread view waits behind. */
function AwayFaceLoading() {
  const message = billingLoadingMessage(usePathname());
  return (
    <div className="flex min-h-0 flex-1 items-center justify-center gap-2 text-muted-foreground" role={message ? "status" : undefined}>
      <IconLoader2 size={20} className="animate-spin" />
      {message && <span className="text-sm">{message}</span>}
    </div>
  );
}

function useWarmAwayFace() {
  /* Not everyone has these three in their menu. */
  const { agents, orders, requests } = useNavModules();
  useEffect(() => {
    /* After first paint and only when the main thread is free — this must
       never compete with the chat face becoming interactive. */
    const warm = () => {
      /* First in line: from home, the likeliest next thing is a message. */
      messageRows.warm();
      SettingsView.warm();
      IntegrationsView.warm();
      if (agents) AgentsView.warm();
      if (orders) OrdersView.warm();
      if (requests) RequestsView.warm();
    };
    if (typeof requestIdleCallback !== "function") {
      const id = setTimeout(warm, 2000);
      return () => clearTimeout(id);
    }
    const id = requestIdleCallback(warm, { timeout: 4000 });
    return () => cancelIdleCallback(id);
  }, [agents, orders, requests]);
}

/** Everything that isn't the chat: they share the page slide's second face. */
type AwayFaceName = "settings" | "integrations" | "agents" | "history" | "requests" | "orders";

const AWAY_LABELS: Record<AwayFaceName, string> = {
  settings: "Settings",
  integrations: "Integrations",
  agents: "Agents",
  history: "Your chats",
  orders: "Orders",
  requests: "Service requests",
};

/* Settings, the integrations store and the phone's chat list share the page
   slide's second face. Which one shows is latched: while none is open (the
   face is sliding out), the last-open one keeps rendering, so the exit
   animation never swaps content mid-flight. Hops between them while VISIBLE
   ride the same quick pane flip the settings sections use — which is also
   what a phone's tab bar wants, since three of its four tabs live here. But
   a swap that happens off-screen (settings was latched, integrations opens
   from home) must be silent: the epoch key remounts AnimatePresence so the
   stale face vanishes instead of playing its exit over the incoming slide. */
function AwayFace({ target }: { target: AwayFaceName | null }) {
  const open = target !== null;

  const [face, setFace] = useState<AwayFaceName>(target ?? "settings");
  const [epoch, setEpoch] = useState(0);
  /* Whether page 2 was showing as of the last committed frame — a swap
     requested while it wasn't gets the silent treatment. */
  const wasOpen = useRef(open);
  /* Nothing on this face exists until it is first asked for: no sections
     mounted, no Convex subscriptions open, behind the chat the whole time.
     Latched rather than tracking `open`, because from the first visit
     onward the face has to stay mounted — that's what lets it slide out
     with its content intact, and keeps a section's state across trips. */
  const [everOpened, setEverOpened] = useState(open);
  if (open && !everOpened) setEverOpened(true);

  /* Derived-state-in-render, so the very first frame of an open already
     wears the right face — an effect would paint the stale one first. */
  if (target !== null && target !== face) {
    setFace(target);
    // This ref deliberately snapshots whether page 2 was visible before
    // this derived-state render; an effect would be one frame too late.
    // eslint-disable-next-line react-hooks/refs
    if (!wasOpen.current) setEpoch((n) => n + 1);
  }

  useEffect(() => {
    wasOpen.current = open;
  }, [open]);

  if (!everOpened) return null;

  return (
    <AnimatePresence key={epoch} mode="popLayout" initial={false}>
      <motion.div
        key={face}
        className="flex min-h-0 flex-1 flex-col"
        {...paneFlip}
      >
        <SectionErrorBoundary
          label={AWAY_LABELS[face]}
          resetKey={face}
        >
          {face === "settings" ? (
            <SettingsView />
          ) : face === "integrations" ? (
            <IntegrationsView />
          ) : face === "agents" ? (
            <AgentsView />
          ) : face === "orders" ? (
            <OrdersView />
          ) : face === "requests" ? (
            <RequestsView />
          ) : (
            <HistoryView />
          )}
        </SectionErrorBoundary>
      </motion.div>
    </AnimatePresence>
  );
}

/* Both faces live here, permanently mounted, so the page slide can animate
   and the composer draft survives a settings trip. The URL decides which
   face is showing (lib/view.tsx); the route pages under app/(shell)/ render
   null — they exist to claim the URLs and carry per-route metadata, and
   arrive here as empty `children`. */
export function AppShell({ children }: { children?: React.ReactNode }) {
  /* The team beta gate sits outside everything: in invite only mode none of
     the shell (and none of its queries, the shared thread listing
     included) mounts until `me` says member. */
  const pathname = usePathname() ?? "/";
  const { threadId } = useView();
  return (
    <>
      {threadId && <WarmMessages />}
      <ShellGate pathname={pathname}>
        <ShellFrame>{children}</ShellFrame>
      </ShellGate>
    </>
  );
}

function ShellFrame({ children }: { children?: React.ReactNode }) {
  const {
    settingsOpen,
    integrationsOpen,
    historyOpen,
    agentsOpen,
    ordersOpen,
    requestsOpen,
    section,
    threadId,
  } = useView();
  /* One answer for both the slide and the face inside it, so page 2 can
     never be showing while claiming to be nothing. */
  const awayFace: AwayFaceName | null = settingsOpen
    ? "settings"
    : integrationsOpen
      ? "integrations"
      : agentsOpen
        ? "agents"
        : ordersOpen
          ? "orders"
          : historyOpen
            ? "history"
            : requestsOpen
              ? "requests"
              : null;
  useWarmAwayFace();
  const { isAuthenticated } = useConvexAuth();
  useDeviceContextReport(isAuthenticated);
  /* Shares the sidebar's subscription — no extra wire traffic. */
  const threads = useThreads(isAuthenticated);
  const { exhausted: allThreadsLoaded, kept } =
    useThreadPaging(isAuthenticated);
  /* From the listing when it's loaded, otherwise fetched on its own (an old
     thread opened from search or a link, past the sidebar's loaded pages). */
  const activeThread = useThreadSummary(threadId, isAuthenticated);

  /* Keep the "which threads are locked" note in step with the server, so a
     chat locked on another device draws its locked face on this one's next
     reload instead of flashing its cached transcript first. Cheap: the
     listing is already subscribed above, and the sync is a no-op unless the
     set actually changed. Locked threads also give up their cached
     transcript here — that snapshot predates the lock and is readable. */
  useEffect(() => {
    if (!threads) return;
    /* Until every page is in, the listing is partial: it can add or clear
       the rows it holds but must not forget locked threads it hasn't
       loaded yet. Rows kept from a failed listing say nothing new. */
    const listed = kept ? [] : threads;
    const seen = activeThread ? [...listed, activeThread] : listed;
    syncLockedIds(seen, allThreadsLoaded);
    for (const thread of seen) {
      if (thread.locked) clearThreadMessageCache(thread.id);
    }
  }, [threads, activeThread, allThreadsLoaded, kept]);

  /* pushState navigation never touches the server, so the tab title is
     ours to keep honest. The server-rendered metadata covers first paint. */
  const { enabled: incognito } = useIncognitoState();
  useEffect(() => {
    const title = awayFace === "settings"
      ? SECTION_TITLES[section]
      : awayFace === "history"
        ? "History"
        : awayFace
          ? AWAY_LABELS[awayFace]
          : activeThread
            ? threadDisplayTitle(activeThread, null)
            : incognito
              ? "Incognito"
              : null;
    document.title = title ? `${title} · FES AI` : "FES AI";
  }, [awayFace, section, activeThread, incognito]);

  return (
    /* A column on a phone (pane above, tab bar below) and a row on a desktop
       (rail beside pane) — the two arrangements of the same two pieces.
       `app-frame` is what app/mobile.css hangs the touch shell off: the
       height that yields to an on-screen keyboard, and the document
       scrolling that gets switched off underneath it. */
    <div className="app-frame flex h-dvh w-full flex-col bg-background md:flex-row">
      <SectionErrorBoundary label="The sidebar" variant="inline">
        <Sidebar />
      </SectionErrorBoundary>
      <main className="raised relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-surface md:my-2 md:mr-2 md:rounded-lg md:border md:border-border">
        <SectionErrorBoundary label="Status" variant="silent">
          <UsageMultiplierBanner />
        </SectionErrorBoundary>
        {/* The page that isn't showing waits a little to the side. Clipped
            here, so `main` has nothing sideways to scroll to. */}
        <PageSlide
          page={awayFace === null ? 1 : 2}
          className="min-h-0 flex-1 overflow-x-clip"
          pageClassName="flex flex-col"
          one={
            <SectionErrorBoundary
              label="This chat"
              resetKey={threadId ?? "home"}
            >
              <ChatView activeThread={activeThread} />
            </SectionErrorBoundary>
          }
          two={<AwayFace target={awayFace} />}
        />
      </main>
      <SectionErrorBoundary label="Navigation" variant="inline">
        <MobileTabBar />
      </SectionErrorBoundary>
      <Toaster />
      <SectionErrorBoundary
        label="Locked chats"
        variant="compact"
        fallbackClassName="fixed bottom-20 left-4 z-50 md:bottom-4"
      >
        <LockDialogs />
      </SectionErrorBoundary>
      <SectionErrorBoundary label="Incognito cleanup" variant="silent">
        <IncognitoJanitor />
      </SectionErrorBoundary>
      <SectionErrorBoundary label="Notices" variant="silent">
        <ResetNoticeDialog enabled={isAuthenticated} />
        <DeploymentWatcher />
      </SectionErrorBoundary>
      {children}
    </div>
  );
}
