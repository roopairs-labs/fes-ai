import type { Doc } from "../_generated/dataModel";
import { hiddenNote } from "./ownFiles";

type Phase = NonNullable<Doc<"messages">["phases"]>[number];

const NAMES: Partial<Record<Phase["kind"], string>> = {
  fes_listings: "Company list",
  fes_locator: "Company list",
  fes_company: "Company profile",
  fes_compare: "Company comparison",
  fes_coverage: "Coverage check",
  fes_brands: "Brand list",
  fes_products: "Product list",
  fes_data: "FES Data answer",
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

/**
 * A reply for a continued chat: its words with a line where each of those cards
 * was, and its other cards at their places in those words.
 */
export function withLeftOutNotes(content: string, phases: Phase[] = []) {
  const placed = phases
    .map((phase) => ({ phase, at: Math.min(phase.contentOffset ?? content.length, content.length) }))
    .sort((one, other) => one.at - other.at);
  const cards: Phase[] = [];
  let words = "";
  let from = 0;
  let last = "";
  for (const { phase, at } of placed) {
    words += content.slice(from, at);
    from = at;
    const [card] = leftOutCards([phase]);
    if (!card) {
      cards.push(phase.contentOffset === undefined ? phase : { ...phase, contentOffset: words.length });
      continue;
    }
    /* As above, one line says it for several lookups at once. */
    if (last === `${at} ${card.name}`) continue;
    last = `${at} ${card.name}`;
    const gapBefore = words && !words.endsWith("\n\n") ? "\n\n" : "";
    const gapAfter = at < content.length && !content.startsWith("\n\n", at) ? "\n\n" : "";
    words += `${gapBefore}*${hiddenNote(card.name)}*${gapAfter}`;
  }
  return { content: words + content.slice(from), phases: cards };
}
