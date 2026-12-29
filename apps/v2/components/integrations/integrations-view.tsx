"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useUser } from "@clerk/nextjs";
import { useQuery } from "convex/react";
import { IconSearch, IconSparkles, IconX } from "@tabler/icons-react";
import { AnimatePresence, motion } from "motion/react";

import { api } from "@whirl/backend/convex/_generated/api";
import type { CatalogCategory } from "@whirl/backend/convex/connectors/categories";
import type { Id } from "@whirl/backend/convex/_generated/dataModel";
import { AuthModal } from "@/components/auth/auth-modal";
import { matchCount, SearchStatus } from "@/components/search-status";
import { SectionErrorBoundary } from "@/components/errors/section-error-boundary";
import { SettingsCard, SettingsRow } from "@/components/settings/settings-rows";
import { Button } from "@/components/ui/button";
import { useCatalogRefresh, useConnectorsOverview } from "@/lib/connectors-data";
import { preloadImage } from "@/lib/image-cache";
import {
  comingSoonIn,
  groupConnected,
  isConnected,
  listIntegrations,
  matchesSearch,
  needsAttention,
  ownServerItem,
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
import { useEscapeToLeave } from "@/lib/use-escape-to-leave";
import { useView } from "@/lib/view";
import { WorkspaceModulePage } from "../workspace-module-page";
import { AdvancedServers } from "./advanced-servers";
import { CatalogApps, FoundApps } from "./all-apps";
import { AppGrid, AppGridLoading } from "./app-grid";
import { CardGroup } from "./card-group";
import { CategoryMenu } from "./category-menu";
import { ComingSoon } from "./coming-soon";
import { HiddenReminders } from "./hidden-reminders";
import { KeptConnections } from "./kept-connections";
import { NothingFound } from "./nothing-found";
import { PageDialogs } from "./page-dialogs";
import { StoreTabs } from "./store-tabs";
import { useCardActions, type PageDialog } from "./use-card-actions";

/* The Integrations page: every app FES AI connects to, in one list, with the
   person's own connections on the same cards. The list is Composio's catalog,
   in Composio's order and under its categories, with the apps that aren't in
   it. "Connected" narrows it to what the person has. A person's own MCP servers sit under Advanced. */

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
  const { locks } = useModelAccess();
  const { integrationsOpen, openHome, openPricing } = useView();
  const signedOut = isLoaded && !user;
  const appsLocked = !signedOut && locks.connectedApps;
  const serversLocked = !signedOut && locks.customServers;
  const paidFeatures = appsLocked
    ? serversLocked ? "Integrations" : "Connected apps"
    : "Custom MCP servers";

  const overview = useConnectorsOverview();
  const store = useIntegrationStore();
  const installed = useInstalledIntegrations();
  const { servers } = useMcpServers();
  /* Our copy of Composio's catalog is for people who are signed in. Without it
     the page has the apps we wrote up ourselves. */
  const catalog = !signedOut && overview?.configured === true;
  const waiting = !signedOut && overview === undefined;
  useCatalogRefresh(integrationsOpen && catalog);

  const [filter, setFilter] = useState<Filter>("all");
  const [query, setQuery] = useState("");
  const [cleared, setCleared] = useState(0);
  const [category, setCategory] = useState<CatalogCategory | null>(null);
  const [dialog, setDialog] = useState<PageDialog | null>(null);
  const [authOpen, setAuthOpen] = useState(false);
  const pane = useRef<HTMLDivElement>(null);
  const chips = useRef<HTMLDivElement>(null);
  const visit = useVisit(integrationsOpen);

  /* A search covers every app, so it leaves the category, and picking a
     category leaves the search. */
  const search = (text: string) => {
    setQuery(text);
    if (text.trim()) setCategory(null);
  };
  const browse = (next: CatalogCategory | null) => {
    setCategory(next);
    setQuery("");
    setCleared((count) => count + 1);
  };

  /* This button goes away once it's pressed, so the keyboard first moves to
     what it leads to. */
  const showAll = () => {
    chips.current?.querySelector("button")?.focus();
    setFilter("all");
  };

  const { busy, actions } = useCardActions({
    blocked: signedOut ? () => setAuthOpen(true) : appsLocked ? openPricing : null,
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
  const ownConnected = own.filter((server) => isConnected(ownServerItem(server))).length;
  const connected = listed.apps.filter(isConnected).length + ownConnected;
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

  useEscapeToLeave(integrationsOpen, pane, openHome);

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
  const soon = comingSoonIn(listed.soon, category).filter((entry) => matchesSearch(entry, q));
  const groups = groupConnected(rest);
  const matches = attention.length + groups.flatMap((group) => group.items).length;
  // The person's own servers are listed below the cards.
  const nothingConnected = matches === 0 && (q !== "" || ownConnected === 0);

  return (
    <div
      ref={pane}
      className="flex min-h-0 flex-1 overflow-y-auto px-4 [scrollbar-gutter:stable_both-edges] md:px-6"
    >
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
          <SearchBox key={cleared} filled={query !== ""} onChange={search} />
        </header>

        {!signedOut && (
          <div ref={chips} className="mt-6 flex flex-wrap items-center justify-between gap-3">
            <StoreTabs
              label="Filter integrations"
              value={filter}
              onChange={setFilter}
              tabs={[
                { value: "all", label: "All" },
                { value: "connected", label: "Connected", count: connected || undefined },
              ]}
            />
            {filter === "all" && catalog && <CategoryMenu value={category} onChange={browse} />}
          </div>
        )}

        {(appsLocked || serversLocked) && (
          <SettingsCard className="mt-6">
            <SettingsRow
              icon={IconSparkles}
              title={`${paidFeatures} are part of the paid plan`}
              description={appsLocked
                ? "Upgrade to connect your apps and use them in chat."
                : "Upgrade to connect your own MCP server and use it in chat."}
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
              {filter === "connected" ? (
                <>
                  <SearchStatus
                    text={
                      !q
                        ? ""
                        : matches === 0
                          ? `Nothing matching “${q}”.`
                          : matchCount(matches, "integration", q)
                    }
                  />
                  {groups.map((group) => (
                    <CardGroup
                      key={group.title}
                      title={group.title}
                      items={group.items}
                      busy={busy}
                      actions={actions}
                    />
                  ))}
                  {overview && <HiddenReminders hidden={overview.hiddenRevocations} />}
                  {nothingConnected && <NothingFound query={q} onShowAll={showAll} />}
                </>
              ) : (
                <>
                  {q ? (
                    <FoundApps
                      query={q}
                      catalog={catalog}
                      listed={listed}
                      soon={soon.length}
                      busy={busy}
                      actions={actions}
                    />
                  ) : catalog ? (
                    <SectionErrorBoundary
                      label="The list of apps"
                      variant="inline"
                      resetKey={category}
                    >
                      <CatalogApps
                        key={visit}
                        category={category}
                        listed={listed}
                        busy={busy}
                        actions={actions}
                      />
                    </SectionErrorBoundary>
                  ) : (
                    <div className="mb-7">
                      {waiting ? (
                        <AppGridLoading />
                      ) : (
                        <AppGrid items={rest} busy={busy} actions={actions} />
                      )}
                    </div>
                  )}
                  {soon.length > 0 && <ComingSoon items={soon} />}
                </>
              )}
            </motion.div>
          </AnimatePresence>
          {!signedOut && !serversLocked && <AdvancedServers own={own} filter={filter} />}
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

/** Counts the visits to the page. It stays mounted behind the chat, so the cards
 *  someone loaded go again a moment after they leave, once it's out of sight. */
function useVisit(open: boolean): number {
  const [visit, setVisit] = useState(0);
  useEffect(() => {
    if (open) return;
    const timer = setTimeout(() => setVisit((count) => count + 1), 1000);
    return () => clearTimeout(timer);
  }, [open]);
  return visit;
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
