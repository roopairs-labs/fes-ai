"use client";

import { useState } from "react";

import { isTerminal, type ChatMessage } from "./messages";

/** The question whose reply is being written, or null when none is. */
function questionBeingAnswered(messages: ChatMessage[]): string | null {
  const reply = messages.findLastIndex(({ role, status }) => role === "assistant" && !isTerminal(status));
  return messages.slice(0, Math.max(reply, 0)).findLast(({ role }) => role === "user")?.id ?? null;
}

/** The one question the scroller may bring to the top. When a reply is
 *  replaced, the scroller goes to the oldest marked row it hasn't been to yet,
 *  so with every question marked a Retry led to the start of the chat.
 *
 *  It's the question being answered, which isn't the last one when an older
 *  reply is retried. It stays marked once that reply has ended, because ending
 *  replaces the reply once more. A new question takes over. */
export function useAnchoredQuestion(messages: ChatMessage[] = []): string | null {
  const last = messages.findLast(({ role }) => role === "user")?.id ?? null;
  const [held, setHeld] = useState({ last, anchored: last });
  const anchored = questionBeingAnswered(messages) ?? (last === held.last ? held.anchored : last);
  if (last !== held.last || anchored !== held.anchored) setHeld({ last, anchored });
  return anchored;
}
