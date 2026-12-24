"use client";

import { useState } from "react";
import {
  IconArrowLeft,
  IconLayoutGrid,
  IconLogin2,
  IconPlugOff,
} from "@tabler/icons-react";

import { AuthModal } from "@/components/auth/auth-modal";
import { Button } from "@/components/ui/button";
import {
  useCatalogRefresh,
  useConnectorsOverview,
  type ConnectorCard,
} from "@/lib/connectors-data";
import { useOAuthResult } from "@/lib/integrations-data";
import { showToast } from "@/lib/toasts";
import { hiddenRemindersText } from "@/lib/connector-status";
import {
  SettingsCard,
  SettingsGroupHeader,
  SettingsHeader,
  SettingsRow,
} from "../settings-rows";
import { RowSkeletons } from "../integrations/installed-row";
import { StoreSearch } from "./store-search";
import { CatalogSearch } from "./catalog-search";
import { ConnectorList } from "./connector-list";

/* Settings > Connectors: the apps a Service Company already runs on (mail,
   calendar, sheets, accounting, CRM), connected through Composio. A curated
   list up top, anything else behind "More". */

export function ConnectorsSection() {
  const overview = useConnectorsOverview();
  const [authOpen, setAuthOpen] = useState(false);
  const [browsing, setBrowsing] = useState(false);
  const ready = overview?.configured === true && overview.signedIn;
  useCatalogRefresh(ready);

  /* The sign-in popup reports back here; rows flip on their own. */
  useOAuthResult(({ ok, error }) => {
    showToast(
      ok ? "Connected." : (error ?? "The sign-in didn't finish. Try again."),
    );
  });

  const curatedSlugs = new Set(overview?.curated.map((c) => c.slug));
  // Connections outside the curated list, plus revokes still being followed
  // for apps no longer connected.
  const otherBySlug = new Map<string, ConnectorCard>();
  for (const c of [
    ...(overview?.connections ?? []),
    ...(overview?.revocations ?? []),
  ]) {
    if (curatedSlugs.has(c.toolkit) || otherBySlug.has(c.toolkit)) continue;
    otherBySlug.set(c.toolkit, {
      slug: c.toolkit,
      name: c.name,
      description: "",
      logoUrl: null,
      categories: [],
    });
  }
  const others = [...otherBySlug.values()];
  const hiddenLines = overview ? hiddenRemindersText(overview.hiddenRevocations) : [];

  return (
    <>
      <SettingsHeader
        title="Connectors"
        description="Connect the apps you already use, like Gmail, QuickBooks or your CRM, so chats can read and act on them."
      />
      <div className="flex flex-col gap-9">
        {!browsing && <StoreSearch />}
        {overview === undefined ? (
          <SettingsCard>
            <RowSkeletons rows={4} />
          </SettingsCard>
        ) : !overview.configured ? (
          <SettingsCard>
            <SettingsRow
              icon={IconPlugOff}
              title="Connectors are not set up on this server"
              description="Whoever runs this server can turn them on by adding a Composio API key. Everything else works as usual."
            />
          </SettingsCard>
        ) : !overview.signedIn ? (
          <SettingsCard>
            <SettingsRow
              icon={IconLogin2}
              title="You're signed out"
              description="Sign in to connect your apps."
              control={
                <Button variant="secondary" onClick={() => setAuthOpen(true)}>
                  Sign in
                </Button>
              }
            />
          </SettingsCard>
        ) : browsing ? (
          <section>
            <SettingsGroupHeader
              title="All connectors"
              description="Search everything Composio can connect to."
              control={
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => setBrowsing(false)}
                >
                  <IconArrowLeft size={14} stroke={2} />
                  Back
                </Button>
              }
            />
            <CatalogSearch
              connections={overview.connections}
              revocations={overview.revocations}
            />
          </section>
        ) : (
          <>
            {hiddenLines.map((line) => (
              <p key={line} className="text-[12px] text-muted-foreground">
                {line}
              </p>
            ))}
            <section>
              <SettingsGroupHeader
                title="Popular with service companies"
                description="Sign in once and every chat can use it."
                control={
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => setBrowsing(true)}
                  >
                    <IconLayoutGrid size={14} stroke={2} />
                    More
                  </Button>
                }
              />
              <SettingsCard>
                <ConnectorList
                  cards={overview.curated}
                  connections={overview.connections}
                  revocations={overview.revocations}
                />
              </SettingsCard>
            </section>
            {others.length > 0 && (
              <section>
                <SettingsGroupHeader title="Your other connectors" />
                <SettingsCard>
                  <ConnectorList
                    cards={others}
                    connections={overview.connections}
                    revocations={overview.revocations}
                  />
                </SettingsCard>
              </section>
            )}
          </>
        )}
      </div>
      <AuthModal open={authOpen} onOpenChange={setAuthOpen} />
    </>
  );
}
