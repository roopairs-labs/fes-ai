import type { ServiceRequestInput } from "@whirl/backend/convex/serviceRequests/validators";

import { teamErrorText } from "@/lib/team-access";
import { showToast } from "@/lib/toasts";
import { NOT_SAVED_LINE, RECORDED_LINE } from "./request-copy";

/* Requests on their way to the server, one per card. Convex holds a mutation
   while the connection is down and delivers it once, even after the form that
   sent it has closed. So opening that card again picks up where it was: still
   saving, recorded, or refused with everything typed still there. Memory only. */

export type Save = {
  /** The request's own key, so sending it again can't record it twice. */
  key: string;
  sent: ServiceRequestInput;
  state: "waiting" | "recorded" | "refused";
  /** Why it was refused, in words for the person. */
  problem?: string;
};

/** How long the end of a save nobody came back to is remembered. */
const KEEP_MS = 60 * 60_000;

const saves = new Map<string, Save>();
const onScreen = new Set<string>();
const listeners = new Set<() => void>();

function put(card: string, save: Save) {
  saves.set(card, save);
  for (const listener of listeners) listener();
}

export function subscribeToSaves(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function saveFor(card: string): Save | undefined {
  return saves.get(card);
}

/** The person has seen how it ended. A save still waiting stays. */
export function forgetSave(card: string) {
  if (saves.get(card)?.state === "waiting") return;
  saves.delete(card);
}

/** Marks the card's dialog as open until the returned function runs. */
export function showingCard(card: string) {
  onScreen.add(card);
  return () => {
    onScreen.delete(card);
  };
}

/** Follows a save to its end. If the card's dialog is open it shows how that
 *  went. Otherwise a toast does, unless someone else has signed in by then. */
export function trackSave(
  card: string,
  { key, sent }: Pick<Save, "key" | "sent">,
  sending: Promise<unknown>,
  stillSignedIn: () => boolean,
) {
  put(card, { key, sent, state: "waiting" });
  const end = (save: Save, line: string) => {
    put(card, save);
    if (!onScreen.has(card) && stillSignedIn()) showToast(line);
    setTimeout(() => {
      if (saves.get(card) === save) saves.delete(card);
    }, KEEP_MS);
  };
  sending.then(
    () => end({ key, sent, state: "recorded" }, RECORDED_LINE),
    (error: unknown) =>
      end({ key, sent, state: "refused", problem: teamErrorText(error, NOT_SAVED_LINE) }, NOT_SAVED_LINE),
  );
}
