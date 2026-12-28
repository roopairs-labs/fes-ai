import type { Doc } from "../_generated/dataModel";

type Phase = NonNullable<Doc<"messages">["phases"]>[number];

const NAMES: Partial<Record<Phase["kind"], string>> = {
  fes_listings: "Company list",
  fes_locator: "Company list",
  fes_company: "Company profile",
  fes_compare: "Company comparison",
  fes_coverage: "Coverage check",
  fes_brands: "Brand list",
  fes_products: "Product list",
  weather: "Weather",
};

/**
 * The cards of a reply that a shared chat leaves out though its words may point
 * at them ("the list above"): what kind of card stood where, and nothing it
 * said. Thinking, sources, tools, and requests to take an action aren't named.
 */
export function leftOutCards(phases: Phase[] = []) {
  const cards: { name: string; contentOffset: number | null; index: number }[] = [];
  for (const [index, phase] of phases.entries()) {
    const name = NAMES[phase.kind];
    if (!name || phase.pending || ("error" in phase && phase.error)) continue;
    const contentOffset = phase.contentOffset ?? null;
    /* A reply can look several things up at once. One line says it. */
    const last = cards.at(-1);
    if (last?.name !== name || last.contentOffset !== contentOffset) cards.push({ name, contentOffset, index });
  }
  return cards;
}
