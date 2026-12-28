"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useUser } from "@clerk/nextjs";
import { useQuery } from "convex/react";
import { IconSearch, IconSparkles, IconX } from "@tabler/icons-react";
import { AnimatePresence, motion } from "motion/react";

import { api } from "@whirl/backend/convex/_generated/api";
import type { Id } from "@whirl/backend/convex/_generated/dataModel";
import { AuthModal } from "@/components/auth/auth-modal";
import { matchCount, SearchStatus } from "@/components/search-status";
import { SettingsCard, SettingsRow } from "@/components/settings/settings-rows";
import { Button } from "@/components/ui/button";
import { useCatalogRefresh, useConnectorsOverview } from "@/lib/connectors-data";
import { preloadImage } from "@/lib/image-cache";
import {
  groupApps,
  groupConnected,
  listIntegrations,
  matchesSearch,
  needsAttention,
  ownServers,
  type IntegrationSources,
} from "@/lib/integration-list";
import {
  useInstalledIntegrations,
  useIntegrationStore,
  useOAuthResult,
} from "@/lib/integrations-data";
import { useMcpServers } from "@/lib/mcp-servers";
import { useModelAccess } from "@/lib/model-access";
import { paneFlip } from "@/lib/motion";
import { showToast } from "@/lib/toasts";
import { useView } from "@/lib/view";
import { WorkspaceModulePage } from "../workspace-module-page";
import { AdvancedServers } from "./advanced-servers";
import { CardGroup } from "./card-group";
import { ComingSoon } from "./coming-soon";
import { EmptyState } from "./empty-state";
import { HiddenReminders } from "./hidden-reminders";
import { KeptConnections } from "./kept-connections";
import { MoreApps } from "./more-apps";
import { PageDialogs } from "./page-dialogs";
import { StoreTabs } from "./store-tabs";
import { useCardActions, type PageDialog } from "./use-card-actions";

/* The Integrations page: every app FES AI connects to, in one list, with the
   person's own connections on the same cards. "Connected" narrows it to
   those. A person's own MCP servers sit under Advanced. */

type Filter = "all" | "connected";

/** Nobody signed out has a connection. */
const SIGNED_OUT: Omit<IntegrationSources, "store"> = {
  overview: { configured: true, connections: [], revocations: [] },
  installed: [],
  servers: [],
};

export function IntegrationsView() {
  return (
    <WorkspaceModulePage module="integrations" blockedContent={<KeptConnections />}>
      <IntegrationsPage />
    </WorkspaceModulePage>
  );
}

function IntegrationsPage() {
  const { user, isLoaded } = useUser();
  const { isPaid } = useModelAccess();
  const { integrationsOpen, openHome, openPricing } = useView();
  const signedOut = isLoaded && !user;
  const locked = !signedOut && isPaid === false;

  const overview = useConnectorsOverview();
  const store = useIntegrationStore();
  const installed = useInstalledIntegrations();
  const { servers } = useMcpServers();
  const canSearchMore = !signedOut && !locked && overview?.configured === true;
  useCatalogRefresh(integrationsOpen && !signedOut && overview?.configured === true);

  const [filter, setFilter] = useState<Filter>("all");
  const [query, setQuery] = useState("");
  const [more, setMore] = useState(false);
  const [dialog, setDialog] = useState<PageDialog | null>(null);
  const [authOpen, setAuthOpen] = useState(false);
  const chips = useRef<HTMLDivElement>(null);
  const moreApps = useRef<HTMLDivElement>(null);

  /* Both of these buttons go away once they're pressed, so the keyboard first
     moves to what they lead to. */
  const showAll = () => {
    chips.current?.querySelector("button")?.focus();
    setFilter("all");
  };
  const showMore = () => {
    moreApps.current?.focus({ preventScroll: true });
    setMore(true);
  };

  const { busy, actions } = useCardActions({
    blocked: signedOut ? () => setAuthOpen(true) : locked ? openPricing : null,
    openDialog: setDialog,
  });

  const listed = useMemo(
    () =>
      listIntegrations(
        signedOut ? { ...SIGNED_OUT, store } : { overview, store, installed, servers },
      ),
    [signedOut, overview, store, installed, servers],
  );
  const own = ownServers(servers, listed.apps);
  const connected = listed.apps.filter((app) => app.connection).length + own.length;
  const openListing =
    dialog?.kind === "listing" ? (store?.find((row) => row.id === dialog.id) ?? null) : null;

  /* ?i=<listing>, from a listing's copy-link button, opens straight into it.
     ?section= is left over from an old Settings address (next.config.ts).
     The address is then cleaned so refresh and back stay put. */
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const id = params.get("i");
    if (id) setDialog({ kind: "listing", id: id as Id<"integrations"> });
    else if (window.location.pathname !== "/integrations" || !params.has("section")) return;
    window.history.replaceState(null, "", "/integrations");
  }, []);

  /* A copied link can outlive its listing. The list saved from the last visit
     can't tell, so this waits for today's. */
  const storeLoaded = useQuery(api.integrationStore.listStore) !== undefined;
  const gone = dialog?.kind === "listing" && storeLoaded && !openListing;
  useEffect(() => {
    if (!gone) return;
    setDialog(null);
    showToast("That integration isn't offered any more.");
  }, [gone]);

  /* Escape backs out to chats, unless a dialog or menu owns the key. */
  useEffect(() => {
    if (!integrationsOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      if (
        document.querySelector(
          "[data-popup-open], [role='dialog']:not([hidden]), [role='menu']:not([hidden])",
        )
      )
        return;
      openHome();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [integrationsOpen, openHome]);

  /* The sign-in window reports back here, and the card changes on its own. A
     listing's dialog says so itself, and this page stays mounted behind the
     chat, where a chat's own dialog does. */
  useOAuthResult(({ ok, error }) => {
    if (!integrationsOpen || openListing) return;
    showToast(ok ? "Connected." : (error ?? "The sign-in didn't finish. Try again."));
  });

  /* Logos decode before the cards ask for them. */
  useEffect(() => {
    for (const row of store ?? []) {
      preloadImage(row.logoUrl);
      preloadImage(row.bannerUrl);
    }
  }, [store]);

  const q = query.trim();
  const found = listed.apps.filter((app) => matchesSearch(app, q));
  const attention = found.filter(needsAttention);
  const rest = found.filter((app) => !needsAttention(app));
  const groups = filter === "all" ? groupApps(rest) : groupConnected(rest);
  const soon = filter === "all" ? listed.soon.filter((entry) => matchesSearch(entry, q)) : [];
  // "Connected" lists the person's own servers too, below the cards.
  const onlyOwn = filter === "connected" && !q && own.length > 0;
  const matches = attention.length + groups.flatMap((group) => group.items).length + soon.length;
  const nothing = !onlyOwn && matches === 0;

  return (
    <div className="flex min-h-0 flex-1 overflow-y-auto px-4 [scrollbar-gutter:stable_both-edges] md:px-6">
      {/* h-fit, or the flex stretch pins this box at pane height and the
          pb-16 lands mid-content, clipping the last group's bottom edge. */}
      <div className="mx-auto h-fit w-full max-w-3xl pt-[max(1rem,env(safe-area-inset-top))] pb-10 md:pt-10 md:pb-16">
        <header className="flex flex-wrap items-center justify-between gap-x-6 gap-y-4">
          <div className="min-w-0 flex-1 basis-80">
            <h1 className="text-xl font-semibold tracking-tight">Integrations</h1>
            <p className="mt-1 text-sm text-muted-foreground">
              Connect the apps you already use, so chats can work with them. Only you can use what
              you connect.
            </p>
          </div>
          <SearchBox filled={query !== ""} onChange={setQuery} />
          <SearchStatus
            text={
              !q
                ? ""
                : matches === 0
                  ? `Nothing matching “${q}”.`
                  : matchCount(matches, "integration", q)
            }
          />
        </header>

        {!signedOut && (
          <div ref={chips} className="mt-6">
            <StoreTabs
              label="Filter integrations"
              value={filter}
              onChange={setFilter}
              tabs={[
                { value: "all", label: "All" },
                { value: "connected", label: "Connected", count: connected || undefined },
              ]}
            />
          </div>
        )}

        {locked && (
          <SettingsCard className="mt-6">
            <SettingsRow
              icon={IconSparkles}
              title="Integrations are part of the paid plan"
              description="Upgrade to connect your apps and use them in chat."
              control={<Button onClick={openPricing}>See plans</Button>}
            />
          </SettingsCard>
        )}

        <div className="mt-6">
          <AnimatePresence mode="popLayout" initial={false}>
            <motion.div key={filter} {...paneFlip}>
              {attention.length > 0 && (
                <CardGroup
                  title="Needs attention"
                  description="Chats can't use these until they're fixed."
                  items={attention}
                  busy={busy}
                  actions={actions}
                />
              )}
              {groups.map((group) => (
                <CardGroup
                  key={group.title}
                  title={group.title}
                  items={group.items}
                  busy={busy}
                  actions={actions}
                />
              ))}
              {soon.length > 0 && <ComingSoon items={soon} />}
              {filter === "connected" && overview && (
                <HiddenReminders hidden={overview.hiddenRevocations} />
              )}
              {nothing && !(more && filter === "all") && (
                <NothingFound query={q} filter={filter} onShowAll={showAll} />
              )}
              {filter === "all" && canSearchMore && (
                <div
                  ref={moreApps}
                  tabIndex={-1}
                  role="group"
                  aria-label="More apps"
                  className="outline-none"
                >
                  {more ? (
                    <MoreApps query={q} listed={listed} busy={busy} actions={actions} />
                  ) : (
                    <div className="mb-7 flex flex-wrap items-center justify-between gap-x-4 gap-y-3 px-1">
                      <p className="text-[13px] text-muted-foreground">
                        Don&apos;t see your app? There are more that we haven&apos;t tested yet.
                      </p>
                      <Button variant="secondary" size="sm" onClick={showMore}>
                        <IconSearch size={13} stroke={2} />
                        {q ? `Look for “${q}”` : "Show more apps"}
                      </Button>
                    </div>
                  )}
                </div>
              )}
            </motion.div>
          </AnimatePresence>
          {!signedOut && !locked && <AdvancedServers own={own} filter={filter} />}
        </div>

        <PageDialogs
          dialog={dialog}
          listing={openListing}
          onClose={() => setDialog(null)}
          onRequireAuth={signedOut ? () => setAuthOpen(true) : undefined}
        />
        <AuthModal open={authOpen} onOpenChange={setAuthOpen} />
      </div>
    </div>
  );
}

/* The box keeps its own text. If React held it, the page redrawing just as
   text lands here, which it does while the list loads, would put the old text
   back before React heard of the new. */
function SearchBox({ filled, onChange }: { filled: boolean; onChange: (value: string) => void }) {
  const input = useRef<HTMLInputElement>(null);
  const clear = () => {
    if (input.current) input.current.value = "";
    onChange("");
  };
  return (
    <label className="flex h-9 w-full max-w-[260px] items-center gap-2 rounded-full bg-well px-3.5 shadow-[inset_0_0_0_1px_var(--well-outline),inset_0_1px_0_0_var(--well-highlight)] transition-shadow focus-within:shadow-[inset_0_0_0_1px_var(--ring)] max-md:max-w-full">
      <IconSearch size={15} stroke={2} className="shrink-0 text-muted-foreground" />
      <input
        ref={input}
        type="search"
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Escape" && filled) {
            event.stopPropagation();
            clear();
          }
        }}
        placeholder="Search integrations"
        aria-label="Search integrations"
        className="w-full min-w-0 bg-transparent text-[13px] outline-none placeholder:text-muted-foreground [&::-webkit-search-cancel-button]:hidden"
      />
      {filled && (
        <button
          type="button"
          aria-label="Clear search"
          onClick={() => {
            clear();
            input.current?.focus();
          }}
          className="-mr-1.5 flex size-6 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors duration-150 hover:bg-foreground/[0.06] hover:text-foreground coarse:-mr-2.5 coarse:size-8"
        >
          <IconX size={14} stroke={2} />
        </button>
      )}
    </label>
  );
}

function NothingFound({
  query,
  filter,
  onShowAll,
}: {
  query: string;
  filter: Filter;
  onShowAll: () => void;
}) {
  const showAll = (
    <Button size="sm" className="mt-1" onClick={onShowAll}>
      See all integrations
    </Button>
  );
  if (query) {
    return (
      <EmptyState
        title={`Nothing matching "${query}"`}
        body="Try a different name, or clear the search to see everything."
        action={filter === "connected" ? showAll : undefined}
      />
    );
  }
  return (
    <EmptyState
      title="Nothing connected yet"
      body="Apps you connect show up here, with their status and a way to disconnect them."
      action={showAll}
    />
  );
}
