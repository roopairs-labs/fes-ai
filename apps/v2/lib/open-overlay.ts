/** Whether a dialog, menu or popup is open and should get the key instead. A
 *  tooltip isn't one: it shows up under the mouse and takes no keys. Search
 *  stays on the page while it's closed, marked `hidden`. */
export function overlayOpen(): boolean {
  return (
    document.querySelector(
      "[role='dialog']:not([hidden]), [role='menu']:not([hidden])",
    ) !== null
  );
}
