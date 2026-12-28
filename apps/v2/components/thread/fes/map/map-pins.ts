import type { LngLat } from "./map-view";

/* DOM for the map's markers. MapLibre positions these with its own
   transform, so the visible dot is a child that can scale freely. Text goes
   in through textContent only. */

export type MapPin = {
  slug: string;
  name: string;
  /** 1-based, matching the number on the chat list row. */
  index: number;
  point: LngLat;
};

export function createPinElement(pin: MapPin): HTMLButtonElement {
  const element = document.createElement("button");
  element.type = "button";
  element.className = "fes-map-pin";
  const dot = document.createElement("span");
  dot.className = "fes-map-pin-dot";
  element.append(dot);
  updatePinElement(element, pin, 0);
  return element;
}

/** `others` is how many more companies this pin stands for, all at its address. */
export function updatePinElement(element: HTMLElement, pin: MapPin, others: number): void {
  const name = others > 0 ? `${pin.name}. ${others} more at this address. Select to see them.` : pin.name;
  element.setAttribute("aria-label", `${pin.index}. ${name}`);
  element.title = name;
  if (others > 0) element.dataset.others = String(others);
  else delete element.dataset.others;
  const dot = element.firstElementChild;
  if (dot) dot.textContent = String(pin.index);
}

export function setPinSelected(element: HTMLElement, selected: boolean): void {
  element.dataset.selected = selected ? "true" : "false";
  element.setAttribute("aria-pressed", selected ? "true" : "false");
  element.style.zIndex = selected ? "2" : "";
}

export function createOriginElement(label: string): HTMLElement {
  const element = document.createElement("div");
  element.className = "fes-map-origin";
  element.title = label;
  element.setAttribute("role", "img");
  element.setAttribute("aria-label", `Searched place: ${label}`);
  return element;
}
