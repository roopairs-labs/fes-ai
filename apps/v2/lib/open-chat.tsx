"use client";

import { createContext, useContext, type ReactNode } from "react";
import { useIsPresent } from "motion/react";

/* The chat you leave stays on the page while it fades out, and its reply goes
   on arriving. What arrives by then must not open anything beside the chat you
   went to. */

const ChatIsOpen = createContext(true);

/** Goes around each chat that fades. */
export function OpenChat({ children }: { children: ReactNode }) {
  return <ChatIsOpen value={useIsPresent()}>{children}</ChatIsOpen>;
}

/** False while the chat this is in fades out. Have the effect that opens
 *  something depend on it: go back before the fade ends and the chat is the
 *  same one, so that is the only thing that tries again. */
export function useChatIsOpen(): boolean {
  return useContext(ChatIsOpen);
}
