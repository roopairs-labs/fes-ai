"use client";

import { createContext, useContext, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useIsPresent } from "motion/react";

/* The chat you leave stays on the page while it fades out, and its reply goes
   on arriving. What arrives by then must not open anything beside the chat you
   went to. */

const ChatIsOpen = createContext<() => boolean>(() => true);

/** Goes around each chat that fades. */
export function OpenChat({ children }: { children: ReactNode }) {
  const isPresent = useIsPresent();
  const open = useRef(isPresent);
  useLayoutEffect(() => {
    open.current = isPresent;
  }, [isPresent]);
  const [isOpen] = useState(() => () => open.current);
  return <ChatIsOpen value={isOpen}>{children}</ChatIsOpen>;
}

/** Says whether the chat this is in is still the open one. Ask it in an effect:
 *  the answer changes without redrawing the chat. */
export function useChatIsOpen(): () => boolean {
  return useContext(ChatIsOpen);
}
