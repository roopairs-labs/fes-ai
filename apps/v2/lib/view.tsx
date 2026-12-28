"use client";

import { useCallback } from "react";
import { usePathname, useRouter } from "next/navigation";

import {
  isSettingsSection,
  MODEL_KEY_HASH,
  settingsPath,
  type SettingsSection,
} from "./settings-sections";

export type { SettingsSection };

/* The page Settings was opened from, which its Back and Escape return to.
   Home when it was opened by its address. */
let beforeSettings = "/";

const isSettingsPath = (pathname: string) =>
  pathname === "/settings" || pathname.startsWith("/settings/");

function goToSettings(path: string) {
  const { pathname } = window.location;
  if (!isSettingsPath(pathname)) beforeSettings = pathname;
  window.history.pushState(null, "", path);
}

/* Which face the shell is showing (chats vs settings vs the integrations
   store), which thread the chat face is on, and the active settings
   section — all derived from the URL. /settings, /settings/<section>,
   /integrations, and /thread/<id> are real routes, so deep links, refresh,
   and the back button all work, and back/forward runs the same page slide.

   Navigation goes through the native History API, which Next syncs into
   usePathname: the face flips the same frame the user clicks, with no
   server round-trip. That's safe precisely because the route pages render
   null — there's nothing to fetch; the shell layout
   (app/(shell)/layout.tsx) already has both faces mounted. */
export function useView() {
  const pathname = usePathname();
  const router = useRouter();

  const settingsOpen = isSettingsPath(pathname);
  const segment = settingsOpen ? (pathname.split("/")[2] ?? "") : "";
  const section: SettingsSection = isSettingsSection(segment)
    ? segment
    : "preferences";

  /* The integrations store rides the same page slide as settings — it's
     the content pane's other "away from chats" face. */
  const integrationsOpen = pathname === "/integrations";

  /* Chat history as a page of its own. It exists for the phone, where the
     tab bar replaced the rail that used to hold the list — but it is a real
     route like the others, so the back button and a deep link both work,
     and a desktop visit renders the same page beside the rail. */
  const historyOpen = pathname === "/history";

  /* Saved agents and the starters: another face on the same page slide. */
  const ordersOpen = pathname === "/orders";
  const agentsOpen = pathname === "/agents";

  /* Service requests the team recorded. */
  const requestsOpen = pathname === "/requests";

  /* None of the faces above: home, or a chat. */
  const chatsOpen =
    !settingsOpen && !integrationsOpen && !historyOpen && !ordersOpen && !agentsOpen && !requestsOpen;

  /* The chat face's current thread; null on home. Junk like
     /thread/a/b just reads as no thread — the route page canonicalizes. */
  const threadSegment = pathname.startsWith("/thread/")
    ? pathname.slice("/thread/".length)
    : "";
  const threadId =
    threadSegment && !threadSegment.includes("/") ? threadSegment : null;

  const openSettings = useCallback((target: SettingsSection = "preferences") => {
    goToSettings(settingsPath(target));
  }, []);

  /* Where every "add your key" prompt lands: the key card, already open. */
  const openModelKey = useCallback(() => {
    goToSettings(settingsPath("models") + MODEL_KEY_HASH);
  }, []);

  const closeSettings = useCallback(() => {
    window.history.pushState(null, "", beforeSettings);
  }, []);

  const openIntegrations = useCallback(() => {
    window.history.pushState(null, "", "/integrations");
  }, []);

  const openAgents = useCallback(() => {
    window.history.pushState(null, "", "/agents");
  }, []);

  const openOrders = useCallback(() => {
    window.history.pushState(null, "", "/orders");
  }, []);

  const openRequests = useCallback(() => {
    window.history.pushState(null, "", "/requests");
  }, []);

  const openHistory = useCallback(() => {
    window.history.pushState(null, "", "/history");
  }, []);

  const openThread = useCallback((id: string) => {
    window.history.pushState(null, "", `/thread/${id}`);
  }, []);

  const openHome = useCallback(() => {
    window.history.pushState(null, "", "/");
  }, []);

  /* Where every upgrade prompt lands. Pricing is a real page outside the
     shell — pushState would swap the URL without mounting it, so this one
     goes through the router. */
  const openPricing = useCallback(() => {
    router.push("/pricing");
  }, [router]);

  return {
    settingsOpen,
    integrationsOpen,
    historyOpen,
    ordersOpen,
    agentsOpen,
    requestsOpen,
    chatsOpen,
    section,
    threadId,
    openSettings,
    openModelKey,
    closeSettings,
    openIntegrations,
    openOrders,
    openAgents,
    openRequests,
    openHistory,
    openThread,
    openHome,
    openPricing,
    setSection: openSettings,
  };
}
