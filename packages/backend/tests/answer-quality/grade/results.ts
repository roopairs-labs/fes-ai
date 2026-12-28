import { FAR_MILES } from "../../../convex/fes/nearestFirst";
import { cardsOf, type Card } from "../cards";
import type { PlayedCall } from "../play";
import type { Question } from "../questions";
import type { Finding } from "./findings";

/** Reps cover whole regions, and dealers and parts suppliers ship. */
const DISTANT_IS_FINE = new Set(["reps", "sells", "parts"]);

const distance = (card: Card) => card.miles ?? Infinity;
/** A confirmed service area counts, however far away the company is. */
const isClose = (card: Card) => card.isReached || distance(card) <= FAR_MILES;
const SAYS_NOBODY_IS_CLOSE = new RegExp(`\\bnone\\b[^.]*\\bwithin ${FAR_MILES} miles\\b`, "i");

/** Order and distance of the cards each lookup put on screen. */
export function gradeResults(question: Question, played: PlayedCall[]): Finding[] {
  const lists = played.map((call) => ({ ...call, cards: cardsOf(call.saved) })).filter(({ cards }) => cards.length > 0);
  const findings: Finding[] = lists.flatMap(({ tool, input, cards, text }) => {
    if (typeof input.zip !== "string") return [];
    return [...outOfOrder(tool, cards), ...(DISTANT_IS_FINE.has(String(input.relation)) ? [] : tooFar(tool, cards, text))];
  });
  const top = lists[0]?.cards[0];
  if (question.first && top?.key !== question.first) {
    findings.push({ rule: "wrong_first", detail: `expected ${question.first} first, got ${top?.key ?? unrecorded(played) ?? "no cards"}` });
  }
  return findings;
}

/** The first search nobody has recorded an answer to. It comes back empty, so
 *  what it should have found says nothing about the app. */
export function unrecorded(played: PlayedCall[]): string | null {
  const request = played.flatMap(({ requests }) => requests).find(({ answered, refused }) => !answered && !refused);
  return request ? `no saved answer in docs/fes/mcp-transcripts for ${request.tool} ${JSON.stringify(request.args)}` : null;
}

function outOfOrder(tool: string, cards: Card[]): Finding[] {
  const at = cards.findIndex((card, i) => {
    const previous = cards[i - 1];
    if (!previous || card.group > previous.group) return false;
    return card.group < previous.group || distance(card) < distance(previous);
  });
  if (at < 0) return [];
  return [{ rule: "not_nearest_first", detail: `${tool}: ${cards[at]!.name} is below ${cards[at - 1]!.name}` }];
}

/** Far companies may only show when nobody is closer, and the model is told so. */
function tooFar(tool: string, cards: Card[], text: string): Finding[] {
  const far = cards.filter((card) => !isClose(card));
  if (far.length === 0 || (far.length === cards.length && SAYS_NOBODY_IS_CLOSE.test(text))) return [];
  return [{ rule: "far_away", detail: `${tool}: ${far.length} of ${cards.length} cards` }];
}
