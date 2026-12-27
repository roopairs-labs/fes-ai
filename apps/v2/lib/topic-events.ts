"use client";

import { createContext, useCallback, useContext } from "react";

import { captureEvent, type TopicEvent } from "./posthog";

/** On inside an ordinary chat (LiveThread in chat-view.tsx). An incognito or
 *  locked chat keeps what it was about to itself, for as long as any of it is
 *  on the page: one that was just left still fades out. */
export const TopicEvents = createContext(false);

/** captureEvent for the events that say what the chat around a component was
 *  about. */
export function useTopicEvent() {
  const allowed = useContext(TopicEvents);
  return useCallback(
    (event: TopicEvent, properties: Record<string, unknown>) => {
      if (allowed) captureEvent(event as never, properties);
    },
    [allowed],
  );
}
