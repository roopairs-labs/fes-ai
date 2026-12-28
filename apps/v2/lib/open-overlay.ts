const OVERLAYS =
  "[data-popup-open]:not([data-slot='tooltip-trigger']), [role='dialog']:not([hidden]), [role='menu']:not([hidden])";

/** Whether a dialog, menu or popup is open and should get the key instead.
 *  Search stays on the page while it's closed, marked `hidden`. A dialog that
 *  asks for itself passes `self`, and what it covers is `inert`. */
export function overlayOpen(self?: Element | null): boolean {
  return Array.from(document.querySelectorAll(OVERLAYS)).some(
    (overlay) => overlay !== self && !overlay.closest("[inert]"),
  );
}
