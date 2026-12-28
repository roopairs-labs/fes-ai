import { newClientSendId } from "./client-send-id";

const KEY = "clock-id";
let inThisTab: string | undefined;

/** Names this browser's clock, the same in all its tabs, so the server can put
 *  two presses in order even when that clock is wrong. Without storage, each
 *  tab names its own. */
export function clockId(): string {
  try {
    const saved = window.localStorage.getItem(KEY);
    if (saved) return saved;
    inThisTab ??= newClientSendId();
    window.localStorage.setItem(KEY, inThisTab);
  } catch {
    inThisTab ??= newClientSendId();
  }
  return inThisTab;
}
