"use client";

import { useEffect, useState } from "react";
import { useAction } from "convex/react";
import { IconArrowLeft, IconBuildingStore, IconLoader2 } from "@tabler/icons-react";
import { api } from "@whirl/backend/convex/_generated/api";
import type { FesToolOutput } from "@whirl/backend/convex/fes/schemas";

import type { RequestPrefill } from "@/components/requests/request-service-form";
import { CloseButton, FullscreenToggle } from "@/components/thread/artifacts/artifact-shell";
import { closeArtifactPanel } from "@/lib/artifact-panel";
import { cn } from "@/lib/utils";
import { titleFromSlug } from "./fes-format";
import { FesErrorNotice } from "./fes-ui";
import { COMPANY_TABS, type CompanyTabId, type CompanyTabProps } from "./company-tabs";

type Profile = FesToolOutput<"get_company">;

type LoadState =
  | { status: "loading" }
  | { status: "ready"; profile: Profile }
  | { status: "error"; message: string };

/* A FES company profile in the artifact side panel. Opened from a
   get_company result it shows at once; opened from a listing card it loads
   the profile by slug. Tabs mirror the fes.directory prototype. */
export function CompanyPanelBody({
  slug,
  profile,
  requestPrefill,
  savedPhase,
  fullscreen,
  onBack,
}: {
  slug: string;
  profile?: Profile;
  /** What the search it was opened from was given. */
  requestPrefill?: RequestPrefill;
  /** The saved result it was opened from. */
  savedPhase?: string;
  fullscreen: boolean;
  /** Set when the profile was opened from the results map. */
  onBack?: () => void;
}) {
  const state = useCompanyProfile(slug, profile);
  const name = state.status === "ready" ? state.profile.company.name : titleFromSlug(slug);
  const types = state.status === "ready" ? state.profile.company.types.join(", ") : "";

  return (
    <>
      <header className="flex h-14 shrink-0 items-center gap-2.5 border-b border-border px-4">
        {onBack ? (
          <button
            type="button"
            onClick={onBack}
            aria-label="Back to map"
            title="Back to map"
            className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-black/[0.04] text-muted-foreground transition-colors duration-150 hover:bg-black/[0.07] hover:text-foreground dark:bg-white/[0.06] dark:hover:bg-white/[0.1]"
          >
            <IconArrowLeft size={16} />
          </button>
        ) : (
          <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-black/[0.04] text-muted-foreground dark:bg-white/[0.06]">
            <IconBuildingStore size={16} />
          </span>
        )}
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="truncate text-[13.5px]/4 font-medium" title={name}>
            {name}
          </span>
          <span className="mt-0.5 truncate text-[11px]/3 text-muted-foreground">
            {types || "FES Directory profile"}
          </span>
        </span>
        <FullscreenToggle fullscreen={fullscreen} />
        <CloseButton onClose={closeArtifactPanel} label="Close profile" />
      </header>
      <div data-panel-scroll className="min-h-0 flex-1 overflow-y-auto outline-none">
        {state.status === "loading" ? (
          <div className="flex h-full items-center justify-center">
            <IconLoader2 size={18} className="animate-spin text-muted-foreground" />
          </div>
        ) : state.status === "error" ? (
          <div className="p-4">
            <FesErrorNotice message={state.message} />
          </div>
        ) : (
          <CompanyProfileView profile={state.profile} requestPrefill={requestPrefill} savedPhase={savedPhase} />
        )}
      </div>
    </>
  );
}

/** The tabbed profile itself, separate from loading so the gallery can show it. */
export function CompanyProfileView({ profile, requestPrefill, savedPhase }: Omit<CompanyTabProps, "onNavigate">) {
  const [tab, setTab] = useState<CompanyTabId>("overview");
  const active = COMPANY_TABS.find((entry) => entry.id === tab) ?? COMPANY_TABS[0];
  const Body = active.Body;

  return (
    <div className="flex flex-col">
      <nav
        role="tablist"
        aria-label="Profile sections"
        className="sticky top-0 z-10 flex gap-5 overflow-x-auto border-b border-border bg-background px-4 [scrollbar-width:none]"
      >
        {COMPANY_TABS.map((entry) => {
          const count = entry.count?.(profile);
          return (
            <button
              key={entry.id}
              type="button"
              role="tab"
              aria-selected={entry.id === tab}
              onClick={() => setTab(entry.id)}
              className={cn(
                "-mb-px flex h-10 shrink-0 items-center gap-1.5 border-b-[1.5px] text-[13px] whitespace-nowrap transition-colors duration-150",
                entry.id === tab
                  ? "border-foreground text-foreground"
                  : "border-transparent text-muted-foreground hover:text-foreground",
              )}
            >
              {entry.label}
              {count !== undefined && <span className="text-muted-foreground/70">{count}</span>}
            </button>
          );
        })}
      </nav>
      {/* A container: the side panel stays narrow on a wide screen. */}
      <div role="tabpanel" className="@container flex flex-col gap-6 px-4 py-5 wrap-anywhere">
        <Body profile={profile} requestPrefill={requestPrefill} savedPhase={savedPhase} onNavigate={setTab} />
      </div>
    </div>
  );
}

/* The panel shell is keyed by slug and data source (artifact-panel.tsx), so
   each opening remounts this hook: state starts from the passed profile or
   "loading", and the effect only runs the fetch. */
function useCompanyProfile(slug: string, initial?: Profile): LoadState {
  const load = useAction(api.fes.actions.getCompany);
  const [state, setState] = useState<LoadState>(
    initial ? { status: "ready", profile: initial } : { status: "loading" },
  );

  useEffect(() => {
    if (initial) return;
    let cancelled = false;
    load({ slug })
      .then((result) => {
        if (cancelled) return;
        setState(
          result.ok
            ? { status: "ready", profile: result.profile }
            : { status: "error", message: result.error },
        );
      })
      .catch(() => {
        if (!cancelled) {
          setState({ status: "error", message: "Couldn't load this company. Try again in a moment." });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [slug, initial, load]);

  return state;
}
