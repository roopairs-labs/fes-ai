import { shouldAutoFrame } from "./map-load";
import type { MapPin } from "./map-pins";

/* Who steers the results map. It keeps every pin in view while locations
   land a few at a time, until the person moves it or a row picked in the
   list has a pin to go to. A pick gets the camera once: pins landing later
   never pull the map back to it, and moving the map first cancels the trip. */
export function createMapCamera() {
  let userMoved = false;
  let pick: string | null = null;
  const pickedPin = (pins: MapPin[]) => pins.find((pin) => pin.slug === pick) ?? null;

  return {
    /** The row picked in the list; null when nothing is, or the pick came from the map. */
    setPick(slug: string | null): void {
      pick = slug;
    },
    /** The person dragged, zoomed or opened a bubble. */
    moved(): void {
      userMoved = true;
      pick = null;
    },
    /** The picked row's pin, handed out once, as soon as it has one. */
    takePick(pins: MapPin[]): MapPin | null {
      const pin = pickedPin(pins);
      if (pin) {
        userMoved = true;
        pick = null;
      }
      return pin;
    },
    /** Whether to keep every pin in view. A picked row with no pin doesn't stop it. */
    framesAll(pins: MapPin[]): boolean {
      return shouldAutoFrame({ userMoved, selectedFrom: pickedPin(pins) ? "list" : null });
    },
  };
}
