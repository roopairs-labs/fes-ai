import { type LngLatLike, type Map as MapLibreMap, Popup } from "maplibre-gl";

import type { MapPin } from "./map-pins";

/* The list of companies at one address, which can't come apart into pins. It
   opens from their bubble, or from the pin of the one that is picked. */

export type StackedCompany = Pick<MapPin, "slug" | "index" | "name">;

/** Numbered buttons that select a company. */
function createStack(
  companies: StackedCompany[],
  selected: string | null,
  onPick: (slug: string) => void,
): HTMLElement {
  const list = document.createElement("ul");
  list.className = "fes-map-stack";
  // Safari stops calling a list without bullets a list.
  list.setAttribute("role", "list");
  list.setAttribute("aria-label", `${companies.length} Service Companies at this spot`);
  for (const company of [...companies].sort((a, b) => a.index - b.index)) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "fes-map-stack-item";
    if (company.slug === selected) button.setAttribute("aria-current", "true");
    const number = document.createElement("span");
    number.className = "fes-map-stack-index";
    number.textContent = String(company.index);
    const name = document.createElement("span");
    name.textContent = company.name;
    button.append(number, name);
    button.addEventListener("click", () => onPick(company.slug));
    const item = document.createElement("li");
    item.append(button);
    list.append(item);
  }
  return list;
}

/** One list at a time. `onLostFocus` hears which companies were in a list that
 *  closed with the focus still in it. */
export function createStackPopup(
  map: MapLibreMap,
  { onPick, onLostFocus }: { onPick: (slug: string) => void; onLostFocus: (numbers: number[]) => void },
) {
  let popup: Popup | null = null;
  const close = () => void popup?.remove();

  const open = (companies: StackedCompany[], at: LngLatLike, selected: string | null) => {
    close();
    const list = createStack(companies, selected, (slug) => {
      close();
      onPick(slug);
    });
    const opened = new Popup({ closeButton: true, maxWidth: "260px", className: "fes-map-stack-popup", offset: 18 })
      .setLngLat(at)
      .setDOMContent(list)
      .addTo(map);
    popup = opened;
    opened.getElement().addEventListener("keydown", (event) => {
      if (event.key !== "Escape") return;
      // The side panel closes on Escape too. It listens further out.
      event.stopPropagation();
      opened.remove();
    });
    opened.on("close", () => {
      popup = null;
      if (document.activeElement === document.body) onLostFocus(companies.map(({ index }) => index));
    });
  };

  return { open, close };
}
