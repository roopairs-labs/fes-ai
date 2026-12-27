/** Whether a dialog, menu or popup is open and should get the key instead.
 *  Search stays on the page while it's closed, marked `hidden`. */
export function overlayOpen(): boolean {
  return (
    document.querySelector(
      "[data-popup-open], [role='dialog']:not([hidden]), [role='menu']:not([hidden])",
    ) !== null
  );
}
