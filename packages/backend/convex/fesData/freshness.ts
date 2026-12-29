/* Whether an offer's figures may still be shown as current. Checked wherever
   they are displayed, at the time they are displayed, because a saved reply is
   read days later. The web app imports this. */

export function offerIsCurrent(staleAfter: string | null, now: number): boolean {
  if (staleAfter === null) return false;
  const until = Date.parse(staleAfter);
  return Number.isFinite(until) && now < until;
}
