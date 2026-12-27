/* What the browser knows about when and where its person is. Each turn tells
   the model the person's local time from this (convex/userContext.ts);
   without it the model is handed the server's UTC clock. */

export type DeviceContext = { timeZone: string; locale?: string };

export function readDeviceContext(): DeviceContext | null {
  try {
    const { timeZone } = Intl.DateTimeFormat().resolvedOptions();
    if (!timeZone) return null;
    return { timeZone, ...(navigator.language ? { locale: navigator.language } : {}) };
  } catch {
    return null;
  }
}

type Page = Pick<Document, "visibilityState" | "addEventListener" | "removeEventListener">;

/**
 * Reports the device now, and again whenever the tab comes back somewhere
 * new: a tab stays open for days, and its person travels. A failed report is
 * tried again the next time the tab comes back. Returns the teardown.
 */
export function keepDeviceContextReported(
  report: (device: DeviceContext) => Promise<unknown>,
  { page = document, read = readDeviceContext }: { page?: Page; read?: () => DeviceContext | null } = {},
): () => void {
  let reported = "";
  const send = () => {
    if (page.visibilityState !== "visible") return;
    const device = read();
    const key = JSON.stringify(device);
    if (!device || key === reported) return;
    reported = key;
    report(device).catch(() => {
      reported = "";
    });
  };
  send();
  page.addEventListener("visibilitychange", send);
  return () => page.removeEventListener("visibilitychange", send);
}
